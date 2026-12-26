import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { ConflictError, ServiceUnavailableError } from '#pikku/error'
import type { DB } from '#job-db/schema.gen.js'
import type { Kysely, Transaction } from 'kysely'
import { QuestionsTab, QuestionHeaders } from './forms.js'
import type { GoogleSheetsGateway, SheetUpdate } from './google-sheets.js'
import { previewMode, refuseInPreview } from '../lib/preview.js'
import { jobApplierPaths, lockedApplication } from './storage.js'

const requirementsTab = 'Job Requirements'
const headers = {
  [requirementsTab]: [
    'Requirement ID',
    'Requirement',
    'Category',
    'Job IDs',
    'Source quotes',
    'Source URLs',
    'Last seen',
  ],
  [QuestionsTab]: QuestionHeaders,
}
type Tab = keyof typeof headers
type Cells = SheetUpdate['values'][number]
type Connection = Kysely<DB> | Transaction<DB>
type Stored = {
  tab: string
  recordId: string
  localRow: number
  cellsJson: string
  baselineJson: string | null
  conflictJson: string | null
}
type SheetRecord = { row: number; cells: Cells }
type Catalog = { tab: Tab; values: unknown[][]; rows: Map<string, SheetRecord>; size: number }
type ObservedConflict = {
  tab: Tab
  id: string
  local: Cells
  remote: Cells | null
  base: Cells | null
}
type Push = { tab: Tab; id: string; row: number; cells: Cells }
type Merge = { save: Stored[]; push: Push[]; conflicts: ObservedConflict[]; pulled: number }

const syncId = 'application-catalogs'
const leaseMilliseconds = 120_000
const tabs = Object.keys(headers) as Tab[]

export type LocalSheetConflict = ObservedConflict
export type LocalSheetStatus = {
  pending: number
  conflicts: number
  queued: boolean
  queuedRevision: number
  lastSyncAt: string | null
  lastError: string | null
}
export type LocalSheetSyncResult = LocalSheetStatus & { pulled: number; pushed: number }
export type LocalSheetPlan = {
  updates: SheetUpdate[]
  preconditions: { range: string; values: unknown[][] }[]
  pulled: number
  queuedRevision: number
  conflicts: LocalSheetConflict[]
}
export type LocalSheetStore = GoogleSheetsGateway & {
  plan(remoteOverride?: GoogleSheetsGateway): Promise<LocalSheetPlan>
  sync(
    remoteOverride?: GoogleSheetsGateway,
    options?: { push?: boolean; acknowledgeRevision?: number },
  ): Promise<LocalSheetSyncResult>
  status(): Promise<LocalSheetStatus>
  requestSync(): Promise<void>
  conflicts(): Promise<LocalSheetConflict[]>
  resolveConflict(tab: string, id: string, choice: 'local' | 'sheet'): Promise<void>
}

function catalogTab(name: string | undefined): Tab | undefined {
  return name && Object.hasOwn(headers, name) ? (name as Tab) : undefined
}

function bounds(range: string): {
  name: string | undefined
  tab: Tab | undefined
  first: number
  last: number
  start: number
  end: number
} {
  const match = range.match(/^'?([^'!]+)'?!([A-Z]+)(\d+)(?::([A-Z]+)(\d+)?)?$/)
  if (!match) throw new Error('Unsupported application catalog range.')
  const [, name, startCol, startRow, endCol, endRow] = match
  const column = (label: string) =>
    label.split('').reduce((i, c) => i * 26 + c.charCodeAt(0) - 64, 0)
  return {
    name,
    tab: catalogTab(name),
    first: Number(startRow),
    last: endCol ? (endRow ? Number(endRow) : Infinity) : Number(startRow),
    start: column(startCol!),
    end: column(endCol ?? startCol!),
  }
}

function tabRange(tab: Tab) {
  return `'${tab}'!A1:${String.fromCharCode(64 + headers[tab].length)}`
}

function pushUpdate(p: Push): SheetUpdate {
  return {
    range: `'${p.tab}'!A${p.row}:${String.fromCharCode(64 + headers[p.tab].length)}${p.row}`,
    values: [p.cells],
  }
}

function formatCells(row: unknown[], tab: Tab): Cells {
  if (row.length > headers[tab].length) throw new Error('Catalog row exceeds its defined columns.')
  return Array.from({ length: headers[tab].length }, (_, i) => {
    const cell = row[i] ?? ''
    if (typeof cell === 'string') {
      if (cell.length > 49_500) throw new Error('A catalog cell exceeds the Google Sheets limit.')
      return cell
    }
    if (typeof cell === 'boolean' || (typeof cell === 'number' && Number.isFinite(cell)))
      return cell
    throw new Error('Catalog cells must contain plain Sheet values.')
  })
}

function requiredId(cells: Cells, tab: Tab): string {
  const id = cells[0]
  if (
    typeof id !== 'string' ||
    (tab === QuestionsTab ? !/^[a-f0-9]{64}$/.test(id) : !/^[\w.-]{1,128}$/.test(id))
  ) {
    throw new Error(`Verify the stable record ID in ${tab}.`)
  }
  return id
}

function parseCatalog(tab: Tab, values: unknown[][]): Catalog {
  if (headers[tab].some((header, i) => values[0]?.[i] !== header)) {
    throw new Error(`Verify the column headers in the Google Sheets ${tab} tab.`)
  }
  const rows = new Map<string, SheetRecord>()
  values.slice(1).forEach((raw, index) => {
    const cells = formatCells(raw, tab)
    if (cells.every((cell) => cell === '')) return
    const id = requiredId(cells, tab)
    if (rows.has(id))
      throw new ConflictError(`Duplicate stable record IDs in the Google Sheets ${tab} tab.`)
    rows.set(id, { row: index + 2, cells })
  })
  return { tab, values, rows, size: values.length }
}

const encode = (cells: Cells | null): string => JSON.stringify(cells)
const decode = (cells: string): Cells => JSON.parse(cells) as Cells
const optional = (cells: string | null): Cells | null =>
  cells === null || cells === 'null' ? null : decode(cells)

function describeConflict(row: Stored): ObservedConflict {
  return {
    tab: row.tab as Tab,
    id: row.recordId,
    local: decode(row.cellsJson),
    remote: optional(row.conflictJson),
    base: optional(row.baselineJson),
  }
}

async function records(db: Connection): Promise<Stored[]> {
  return db
    .selectFrom('jobApplierCatalogRows')
    .selectAll()
    .orderBy('tab')
    .orderBy('localRow')
    .execute()
}

function merge(existing: Stored[], catalogs: Catalog[]): Merge {
  const result: Merge = { save: [], push: [], conflicts: [], pulled: 0 }
  for (const catalog of catalogs) {
    const local = existing.filter((row) => row.tab === catalog.tab)
    const byId = new Map(local.map((row) => [row.recordId, row]))
    let localRow = Math.max(1, ...local.map((row) => row.localRow))
    let sheetRow = catalog.size
    for (const [id, fresh] of catalog.rows) {
      if (byId.has(id)) continue
      const cells = encode(fresh.cells)
      result.save.push({
        tab: catalog.tab,
        recordId: id,
        localRow: ++localRow,
        cellsJson: cells,
        baselineJson: cells,
        conflictJson: null,
      })
      result.pulled++
    }
    for (const row of local) {
      const current = catalog.rows.get(row.recordId)
      const remote = current ? encode(current.cells) : null
      if (remote === row.cellsJson) {
        result.save.push({ ...row, baselineJson: remote, conflictJson: null })
      } else if (remote !== null && row.cellsJson === row.baselineJson) {
        result.save.push({ ...row, cellsJson: remote, baselineJson: remote, conflictJson: null })
        result.pulled++
      } else if (remote === row.baselineJson) {
        result.push.push({
          tab: catalog.tab,
          id: row.recordId,
          row: current?.row ?? ++sheetRow,
          cells: decode(row.cellsJson),
        })
        if (row.conflictJson !== null) result.save.push({ ...row, conflictJson: null })
      } else {
        const conflicted = { ...row, conflictJson: remote ?? 'null' }
        result.save.push(conflicted)
        result.conflicts.push(describeConflict(conflicted))
      }
    }
  }
  return result
}

async function saveRows(db: Connection, rows: Stored[]): Promise<void> {
  if (!rows.length) return
  // Bound individual batches to SQLite's bind parameter limit.
  for (let cursor = 0; cursor < rows.length; cursor += 100) {
    await db
      .insertInto('jobApplierCatalogRows')
      .values(rows.slice(cursor, cursor + 100))
      .onConflict((conflict) =>
        conflict.columns(['tab', 'recordId']).doUpdateSet((ref) => ({
          cellsJson: ref.ref('excluded.cellsJson'),
          baselineJson: ref.ref('excluded.baselineJson'),
          conflictJson: ref.ref('excluded.conflictJson'),
        })),
      )
      .execute()
  }
}

export function localSheetStore(
  db: Kysely<DB>,
  upstream?: GoogleSheetsGateway,
  paths = jobApplierPaths(),
): LocalSheetStore {
  // Domain edits read and validate an exact revision under these same locks.
  // Keep the brief SQLite pull transaction ordered with those edits. Remote
  // requests happen outside the locks so a slow connection cannot block editing.
  const withLocalCatalogLocks = <T>(task: () => Promise<T>) =>
    lockedApplication(join(paths.local, 'sheet-writes'), () =>
      lockedApplication(join(paths.local, 'submission-forms'), task),
    )

  function remote(override?: GoogleSheetsGateway): GoogleSheetsGateway {
    refuseInPreview()
    const gateway = override ?? upstream
    if (!gateway)
      throw new ServiceUnavailableError(
        'Connect Google Sheets to synchronize the local application catalogs.',
      )
    return gateway
  }

  const catalogsFrom = (gateway: GoogleSheetsGateway) =>
    Promise.all(tabs.map(async (tab) => parseCatalog(tab, await gateway.read(tabRange(tab)))))

  // A preview saves edits as already matching the Sheet, so none can be pushed later.
  async function queue(connection: Connection): Promise<void> {
    if (previewMode()) return
    await connection
      .insertInto('jobApplierCatalogSync')
      .values({ id: syncId, queuedRevision: 1 })
      .onConflict((conflict) =>
        conflict.column('id').doUpdateSet((ref) => ({
          queuedRevision: ref('jobApplierCatalogSync.queuedRevision', '+', 1),
        })),
      )
      .execute()
  }

  async function queueRevision(connection: Connection): Promise<number> {
    const row = await connection
      .selectFrom('jobApplierCatalogSync')
      .select('queuedRevision')
      .where('id', '=', syncId)
      .executeTakeFirst()
    return row?.queuedRevision ?? 0
  }

  async function status(): Promise<LocalSheetStatus> {
    const [all, sync] = await Promise.all([
      records(db),
      db
        .selectFrom('jobApplierCatalogSync')
        .select(['lastSyncAt', 'lastError', 'queuedRevision', 'completedRevision'])
        .where('id', '=', syncId)
        .executeTakeFirst(),
    ])
    return {
      pending: all.filter((row) => row.cellsJson !== row.baselineJson && row.conflictJson === null)
        .length,
      conflicts: all.filter((row) => row.conflictJson !== null).length,
      queued:
        all.some((row) => row.cellsJson !== row.baselineJson || row.conflictJson !== null) ||
        (sync?.queuedRevision ?? 0) > (sync?.completedRevision ?? 0),
      queuedRevision: sync?.queuedRevision ?? 0,
      lastSyncAt: sync?.lastSyncAt ?? null,
      lastError: sync?.lastError ?? null,
    }
  }

  async function acquireLease(): Promise<{ lease: string; requested: number }> {
    const lease = randomUUID()
    const now = Date.now()
    await db
      .insertInto('jobApplierCatalogSync')
      .values({ id: syncId })
      .onConflict((conflict) => conflict.column('id').doNothing())
      .execute()
    const result = await db
      .updateTable('jobApplierCatalogSync')
      .set({ leaseId: lease, leaseUntil: now + leaseMilliseconds })
      .where('id', '=', syncId)
      .where('leaseUntil', '<=', now)
      .returning('queuedRevision')
      .executeTakeFirstOrThrow(
        () => new ConflictError('Application catalog sync is already running.'),
      )
    return { lease, requested: result.queuedRevision }
  }

  async function releaseLease(
    lease: string,
    lastError: string | null,
    revision?: number,
  ): Promise<void> {
    await db.transaction().execute(async (tx) => {
      const current = await tx
        .selectFrom('jobApplierCatalogSync')
        .select('completedRevision')
        .where('id', '=', syncId)
        .where('leaseId', '=', lease)
        .executeTakeFirst()
      if (!current) return
      const unresolved = (await records(tx)).some(
        (row) => row.cellsJson !== row.baselineJson || row.conflictJson !== null,
      )
      await tx
        .updateTable('jobApplierCatalogSync')
        .set({
          leaseId: null,
          leaseUntil: 0,
          lastError,
          ...(lastError === null ? { lastSyncAt: new Date().toISOString() } : {}),
          ...(lastError === null && revision !== undefined && !unresolved
            ? { completedRevision: Math.max(current.completedRevision, revision) }
            : {}),
        })
        .where('id', '=', syncId)
        .where('leaseId', '=', lease)
        .execute()
    })
  }

  return {
    async read(range) {
      const { name, tab, first, last, start, end } = bounds(range)
      if (!tab) {
        if (name === 'Opportunities') return remote().read(range)
        throw new Error(
          'Only application catalog reads and selected tracker lookups are supported.',
        )
      }
      const rows = await db
        .selectFrom('jobApplierCatalogRows')
        .select(['localRow', 'cellsJson'])
        .where('tab', '=', tab)
        .orderBy('localRow')
        .execute()
      const final = Math.min(last, rows.at(-1)?.localRow ?? 1)
      const positions = new Map(rows.map((row) => [row.localRow, decode(row.cellsJson)]))
      return Array.from({ length: Math.max(0, final - first + 1) }, (_, index) => {
        const line = first + index
        const data = line === 1 ? headers[tab] : (positions.get(line) ?? [])
        return data.slice(start - 1, end)
      })
    },

    async write(updates) {
      await db.transaction().execute(async (tx) => {
        const all = await records(tx)
        const proposed: Stored[] = []
        for (const update of updates) {
          const { tab, first, last, start, end } = bounds(update.range)
          if (
            !tab ||
            first < 2 ||
            start !== 1 ||
            end !== headers[tab].length ||
            !Number.isFinite(last) ||
            update.values.length !== last - first + 1
          ) {
            throw new Error('Write complete application catalog rows under their fixed headers.')
          }
          update.values.forEach((value, index) => {
            const cells = formatCells(value, tab)
            const id = requiredId(cells, tab)
            const localRow = first + index
            const sameId = all.find((row) => row.tab === tab && row.recordId === id)
            const sameRow = all.find((row) => row.tab === tab && row.localRow === localRow)
            if ((sameId && sameId.localRow !== localRow) || (sameRow && sameRow.recordId !== id)) {
              throw new ConflictError(
                'The local catalog changed. Refresh its row IDs before saving.',
              )
            }
            const next = {
              tab,
              recordId: id,
              localRow: localRow,
              cellsJson: encode(cells),
              baselineJson: previewMode() ? encode(cells) : (sameId?.baselineJson ?? null),
              conflictJson: sameId?.conflictJson ?? null,
            }
            if (sameId) Object.assign(sameId, next)
            else all.push(next)
            proposed.push(next)
          })
        }
        await saveRows(tx, proposed)
        if (proposed.length) await queue(tx)
      })
    },

    async plan(override) {
      const remoteRows = await catalogsFrom(remote(override))
      const { result, revision } = await db.transaction().execute(async (tx) => ({
        result: merge(await records(tx), remoteRows),
        revision: await queueRevision(tx),
      }))
      return {
        updates: result.push.map(pushUpdate),
        preconditions: remoteRows.map((catalog) => ({
          range: tabRange(catalog.tab),
          values: catalog.values,
        })),
        pulled: result.pulled,
        queuedRevision: revision,
        conflicts: result.conflicts,
      }
    },

    async sync(override, options = {}) {
      const gateway = remote(override)
      const { lease, requested } = await acquireLease()
      const revision = Math.max(0, Math.min(requested, options.acknowledgeRevision ?? requested))
      let failure: string | null = null
      try {
        const snapshot = await catalogsFrom(gateway)
        const staged = await withLocalCatalogLocks(() =>
          db.transaction().execute(async (tx) => {
            const result = merge(await records(tx), snapshot)
            await saveRows(tx, result.save)
            return result
          }),
        )

        let pushed = 0
        if (options.push !== false && staged.push.length) {
          const fresh = await catalogsFrom(gateway)
          if (
            JSON.stringify(fresh.map((tab) => tab.values)) !==
            JSON.stringify(snapshot.map((tab) => tab.values))
          ) {
            throw new ConflictError(
              'Google Sheets changed while preparing the sync. Retry with its current rows.',
            )
          }
          await gateway.write(staged.push.map(pushUpdate))
          const readback = await catalogsFrom(gateway)
          let mismatch = false
          for (const sent of staged.push) {
            const confirmed = readback.find((tab) => tab.tab === sent.tab)?.rows.get(sent.id)
            if (confirmed && encode(confirmed.cells) === encode(sent.cells)) {
              await db
                .updateTable('jobApplierCatalogRows')
                .set({
                  baselineJson: encode(sent.cells),
                  conflictJson: null,
                })
                .where('tab', '=', sent.tab)
                .where('recordId', '=', sent.id)
                .execute()
              pushed++
            } else {
              await db
                .updateTable('jobApplierCatalogRows')
                .set({
                  conflictJson: encode(confirmed?.cells ?? null),
                })
                .where('tab', '=', sent.tab)
                .where('recordId', '=', sent.id)
                .execute()
              mismatch = true
            }
          }
          if (mismatch)
            throw new ConflictError(
              'Google Sheets returned a different catalog row after the write.',
            )
        }
        await releaseLease(lease, null, revision)
        return { ...(await status()), pulled: staged.pulled, pushed }
      } catch (error) {
        failure =
          error instanceof Error
            ? error.message.slice(0, 250)
            : 'Application catalog synchronization failed.'
        throw error
      } finally {
        if (failure !== null) await releaseLease(lease, failure)
      }
    },

    status,
    requestSync: () => queue(db),

    async conflicts() {
      return (await records(db)).filter((row) => row.conflictJson !== null).map(describeConflict)
    },

    async resolveConflict(tab, id, choice) {
      if (!catalogTab(tab)) throw new Error('Unknown application catalog.')
      await withLocalCatalogLocks(() =>
        db.transaction().execute(async (tx) => {
          const row = await tx
            .selectFrom('jobApplierCatalogRows')
            .selectAll()
            .where('tab', '=', tab)
            .where('recordId', '=', id)
            .executeTakeFirst()
          if (!row?.conflictJson)
            throw new ConflictError('This catalog record no longer has a conflict.')
          const observed = optional(row.conflictJson)
          if (choice === 'sheet' && observed === null)
            throw new ConflictError('The sheet row was removed. Keep the local row to restore it.')
          const kept = choice === 'sheet' ? encode(observed) : row.cellsJson
          await tx
            .updateTable('jobApplierCatalogRows')
            .set({
              cellsJson: kept,
              baselineJson: previewMode() ? kept : observed ? encode(observed) : null,
              conflictJson: null,
            })
            .where('tab', '=', tab)
            .where('recordId', '=', id)
            .execute()
          await queue(tx)
        }),
      )
    },
  }
}
