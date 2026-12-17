import { ConflictError } from '#pikku/error'
import { pikkuSessionlessFunc } from '#pikku/function'
import { requireGoogleSheets } from '../../job-applier/google-sheets.js'
import { connectorSnapshot } from '../../job-applier/sheet-sync-runtime.js'
import type { LocalSheetStore } from '../../job-applier/local-sheet-store.js'
import {
  ConnectorConfirm,
  ConnectorPlan,
  ConnectorSnapshot,
  SheetSyncInput,
  SheetSyncStatus,
} from './sheet-sync.schemas.js'

async function status(catalog: LocalSheetStore, configured: boolean) {
  const local = await catalog.status()
  return {
    configured,
    dirty: local.pending,
    conflicts: local.conflicts,
    lastSyncedAt: local.lastSyncAt ?? undefined,
    error: local.lastError ?? undefined,
    queued: local.queued,
  }
}

export const getCatalogSyncStatus = pikkuSessionlessFunc({
  description: 'Read pending catalog work and unresolved sync conflicts.',
  input: SheetSyncInput,
  output: SheetSyncStatus,
  func: async ({ catalogSheets, googleSheets }) => status(catalogSheets, Boolean(googleSheets)),
})

export const startManualCatalogSync = pikkuSessionlessFunc({
  description: 'Reconcile the two local catalogs with the configured Google Sheets tracker.',
  input: SheetSyncInput,
  output: SheetSyncStatus,
  func: async ({ catalogSheets, googleSheets }) => {
    await catalogSheets.sync(requireGoogleSheets(googleSheets))
    return status(catalogSheets, true)
  },
})

export const planConnectorCatalogSync = pikkuSessionlessFunc({
  description: 'Compare live tracker rows provided by Codex with the local catalogs.',
  input: ConnectorSnapshot,
  output: ConnectorPlan,
  func: async ({ catalogSheets, catalogSyncTickets }, snapshot) => {
    const plan = await catalogSheets.plan(connectorSnapshot(snapshot))
    const token = catalogSyncTickets.add({
      updates: plan.updates,
      queuedRevision: plan.queuedRevision,
    })
    return {
      token,
      updates: plan.updates,
      preconditions: plan.preconditions,
      conflicts: plan.conflicts.length,
    }
  },
})

export const confirmConnectorCatalogSync = pikkuSessionlessFunc({
  description: 'Reconcile verified post-write connector rows and acknowledge completed changes.',
  input: ConnectorConfirm,
  output: SheetSyncStatus,
  func: async (
    { catalogSheets, googleSheets, catalogSyncTickets },
    { token, requirements, questions },
  ) => {
    const plan = catalogSyncTickets.peek(token)
    if (!plan)
      throw new ConflictError(
        'The connector plan expired. Read the tracker and plan the sync again.',
      )
    for (const update of plan.updates) {
      const current = update.range.includes("'Job Requirements'") ? requirements : questions
      for (const expected of update.values) {
        const observed = current.find((row) => row[0] === expected[0])
        if (!observed || expected.some((value, i) => value !== (observed[i] ?? ''))) {
          throw new ConflictError(
            'The tracker does not contain the planned revision. Reread it and retry.',
          )
        }
      }
    }
    await catalogSheets.sync(connectorSnapshot({ requirements, questions }), {
      push: false,
      acknowledgeRevision: plan.queuedRevision,
    })
    catalogSyncTickets.remove(token)
    return status(catalogSheets, Boolean(googleSheets))
  },
})
