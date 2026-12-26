import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createBunSqliteKysely } from '@pikku/kysely-bun-sqlite'
import { sql } from 'kysely'
import type { DB } from '#pikku/db/schema.gen.js'
import { localSheetStore, type LocalSheetStore } from '../../src/job-applier/local-sheet-store.js'
import { QuestionsTab, QuestionHeaders } from '../../src/job-applier/forms.js'
import type { GoogleSheetsGateway, SheetUpdate } from '../../src/job-applier/google-sheets.js'
import { jobApplierPaths } from '../../src/job-applier/storage.js'

const requirementsTab = 'Job Requirements'
const req = (row: number) => `'${requirementsTab}'!A${row}:G${row}`
const headers = [
  'Requirement ID',
  'Requirement',
  'Category',
  'Job IDs',
  'Source quotes',
  'Source URLs',
  'Last seen',
]
type Row = SheetUpdate['values'][number]
const record = (id: string, text: string): Row => [
  id,
  text,
  'qualification',
  '42',
  '[]',
  '[]',
  '2026-12-17',
]

// The same steps, in the same order, as the sync workflow.
async function sync(store: LocalSheetStore, remote: GoogleSheetsGateway, write = true) {
  const { queuedRevision, pulled } = await store.compare(remote)
  const sent = write ? await store.push(remote) : []
  await store.confirm(sent, queuedRevision, remote)
  return { ...(await store.status()), pulled, pushed: sent.length }
}

async function fixture() {
  const db = createBunSqliteKysely<DB>({ filename: ':memory:' })
  for (const file of ['0011-job-applier-catalog-sync.sql', '0012-job-applier-sync-queue.sql']) {
    const migration = readFileSync(
      new URL('../../../../db/sqlite/' + file, import.meta.url),
      'utf8',
    )
    for (const statement of migration.split(';').filter((part) => part.trim())) {
      await sql.raw(statement).execute(db)
    }
  }
  const paths = jobApplierPaths(mkdtempSync(join(tmpdir(), 'job-applier-sheet-test-')))
  const store = localSheetStore(db, undefined, paths)
  const rows: Row[] = [headers, record('remote-id', 'Existing Sheet value')]
  const writes: SheetUpdate[][] = []
  const remote: GoogleSheetsGateway = {
    read: async (range) => structuredClone(range.includes(QuestionsTab) ? [QuestionHeaders] : rows),
    write: async (updates) => {
      writes.push(structuredClone(updates))
      for (const { range, values } of updates) {
        const match = range.match(/!A(\d+):[GO]\d+$/)
        assert.ok(match)
        rows[Number(match[1]) - 1] = values[0]
      }
    },
  }
  return {
    db,
    store,
    rows,
    writes,
    remote,
    async close() {
      await db.destroy()
      rmSync(paths.root, { recursive: true, force: true })
    },
  }
}

void test('catalog writes work offline, plans only preview, and pushes target the current remote row by stable ID', async (t) => {
  const f = await fixture()
  t.after(() => f.close())
  assert.deepEqual(await f.store.read("'Job Requirements'!A1:G"), [headers])
  await f.store.write([{ range: req(2), values: [record('local-id', 'Offline value')] }])
  const plan = await f.store.plan(f.remote)
  assert.equal(plan.updates[0].range, req(3))
  assert.equal(plan.pulled, 1)
  assert.equal(f.writes.length, 0)
  assert.equal((await f.store.read("'Job Requirements'!A1:G")).length, 2)
  const readOnly = await sync(f.store, f.remote, false)
  assert.equal(readOnly.pulled, 1)
  assert.equal(readOnly.pending, 1)
  assert.equal(f.writes.length, 0)
  const sent = await sync(f.store, f.remote)
  assert.equal(sent.pushed, 1)
  assert.equal(sent.pending, 0)
  ;[f.rows[1], f.rows[2]] = [f.rows[2], f.rows[1]]
  await f.store.write([{ range: req(2), values: [record('local-id', 'Changed offline again')] }])
  await sync(f.store, f.remote)
  assert.equal(f.rows[1][1], 'Changed offline again')
  assert.equal(f.rows[2][1], 'Existing Sheet value')
})

void test('conflicts preserve both edited rows and an interrupted acknowledgement does not duplicate a write', async (t) => {
  const f = await fixture()
  t.after(() => f.close())
  await sync(f.store, f.remote)
  await f.store.write([{ range: req(2), values: [record('remote-id', 'Local edit')] }])
  f.rows[1] = record('remote-id', 'Remote edit')
  const synced = await sync(f.store, f.remote)
  assert.equal(synced.conflicts, 1)
  assert.equal(f.writes.length, 0)
  const [conflict] = await f.store.conflicts()
  assert.equal(conflict.local[1], 'Local edit')
  assert.equal(conflict.remote?.[1], 'Remote edit')
  assert.equal(conflict.base?.[1], 'Existing Sheet value')
  await f.store.resolveConflict(requirementsTab, 'remote-id', 'local')
  await assert.rejects(
    () =>
      sync(f.store, {
        ...f.remote,
        async write(updates) {
          await f.remote.write(updates)
          throw new Error('Connection interrupted after Google wrote the row')
        },
      }),
    /Connection interrupted/,
  )
  assert.equal((await f.store.status()).pending, 1)
  const recovered = await sync(f.store, f.remote)
  assert.equal(recovered.pending, 0)
  assert.equal(recovered.conflicts, 0)
  assert.equal(f.writes.length, 1)
  f.rows.pop()
  const deleted = await sync(f.store, f.remote)
  assert.equal(deleted.conflicts, 1)
  assert.equal((await f.store.conflicts())[0].remote, null)
  assert.equal((await f.store.read(req(2)))[0][1], 'Local edit')
})

void test('verified readback cannot clear a save queued after the connector plan', async (t) => {
  const f = await fixture()
  t.after(() => f.close())
  assert.equal((await f.store.status()).queued, false)
  await f.store.requestSync()
  const plan = await f.store.plan(f.remote)
  assert.equal((await f.store.status()).queued, true)
  assert.equal(f.writes.length, 0)
  await f.store.requestSync()
  await f.store.confirm(plan.rows, plan.queuedRevision, f.remote)
  assert.equal((await f.store.status()).queued, true)
  await sync(f.store, f.remote, false)
  assert.equal((await f.store.status()).queued, false)
})

void test('a preview saves edits locally and never leaves one waiting for the Sheet', async (t) => {
  const f = await fixture()
  t.after(() => f.close())
  await f.store.write([{ range: req(2), values: [record('before', 'Queued before the copy')] }])
  const queued = await f.store.status()
  process.env.JOB_APPLIER_PREVIEW = '1'
  t.after(() => delete process.env.JOB_APPLIER_PREVIEW)
  await f.store.write([{ range: req(3), values: [record('edited', 'Preview edit')] }])
  await f.store.requestSync()
  const refusal = {
    message: 'This is a preview copy. Sending, form filling and syncing are turned off.',
  }
  await assert.rejects(f.store.compare(f.remote), refusal)
  await assert.rejects(f.store.push(f.remote), refusal)
  await assert.rejects(f.store.confirm([], 0, f.remote), refusal)
  await assert.rejects(f.store.plan(f.remote), refusal)
  await assert.rejects(f.store.read("'Opportunities'!A1:B2"), refusal)
  assert.deepEqual(await f.store.read(req(3)), [record('edited', 'Preview edit')])
  assert.deepEqual(await f.store.status(), queued)
  assert.deepEqual(f.writes, [])
  // Even a later sync outside preview has nothing from the preview to push.
  delete process.env.JOB_APPLIER_PREVIEW
  const { updates } = await f.store.plan(f.remote)
  assert.equal(JSON.stringify(updates).includes('Preview edit'), false)
})

void test('a row edited in the Sheet after the comparison is kept and becomes a conflict', async (t) => {
  const f = await fixture()
  t.after(() => f.close())
  await sync(f.store, f.remote)
  await f.store.write([{ range: req(2), values: [record('remote-id', 'Local edit')] }])
  const { toWrite, queuedRevision } = await f.store.compare(f.remote)
  assert.equal(toWrite, 1)
  f.rows[1] = record('remote-id', 'Edited in the Sheet meanwhile')
  const sent = await f.store.push(f.remote)
  assert.deepEqual(sent, [])
  assert.deepEqual(f.writes, [])
  await f.store.confirm(sent, queuedRevision, f.remote)
  assert.equal(f.rows[1][1], 'Edited in the Sheet meanwhile')
  assert.equal((await f.store.status()).conflicts, 1)
  assert.equal((await f.store.status()).queued, true)
})

void test('an edit saved here during a write stays pending against the row that was sent', async (t) => {
  const f = await fixture()
  t.after(() => f.close())
  await sync(f.store, f.remote)
  await f.store.write([{ range: req(2), values: [record('remote-id', 'First')] }])
  const { queuedRevision } = await f.store.compare(f.remote)
  const sent = await f.store.push(f.remote)
  await f.store.write([{ range: req(2), values: [record('remote-id', 'Second')] }])
  assert.equal(await f.store.confirm(sent, queuedRevision, f.remote), true)
  const status = await f.store.status()
  assert.deepEqual([status.pending, status.conflicts, status.queued], [1, 0, true])
  assert.equal(JSON.stringify(sent).includes('First'), false)
  await sync(f.store, f.remote)
  assert.equal(f.rows[1][1], 'Second')
  assert.equal((await f.store.status()).queued, false)
})

void test('a write Google did not keep is never recorded as synced', async (t) => {
  const f = await fixture()
  t.after(() => f.close())
  await f.store.write([{ range: req(2), values: [record('local-id', 'Lost')] }])
  await assert.rejects(
    sync(f.store, { ...f.remote, write: async () => {} }),
    /does not show the rows/,
  )
  const status = await f.store.status()
  assert.deepEqual([status.pending, status.lastSyncAt], [1, null])
})

void test('a lease and error left by the previous version do not block a sync', async (t) => {
  const f = await fixture()
  t.after(() => f.close())
  await sql`insert into job_applier_catalog_sync(id,lease_id,lease_until,last_error,queued_revision,completed_revision)
    values('application-catalogs','old',${Date.now() + 1e9},'Old error',7,5)`.execute(f.db)
  assert.equal((await f.store.status()).queued, true)
  await sync(f.store, f.remote)
  const status = await f.store.status()
  assert.deepEqual([status.queued, status.queuedRevision], [false, 7])
})
