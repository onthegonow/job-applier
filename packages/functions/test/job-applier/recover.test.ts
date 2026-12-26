import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { createBunSqliteKysely } from '@pikku/kysely-bun-sqlite'
import { sql } from 'kysely'
import type { DB } from '#job-db/schema.gen.js'
import { claim, enqueue } from '../../src/job-applier/codex-queue.js'
import {
  publishCodexOutcome,
  recoverCodexTurns,
} from '../../src/functions/workflow/codex.function.js'

async function database() {
  const db = createBunSqliteKysely<DB>({ filename: ':memory:' })
  for (const file of ['0019-codex-runs.sql', '0021-fill-progress.sql', '0023-inbox.sql']) {
    const migration = readFileSync(
      new URL('../../../../db/sqlite/' + file, import.meta.url),
      'utf8',
    )
    for (const statement of migration.split(';').filter((part) => part.trim()))
      await sql.raw(statement).execute(db)
  }
  return db
}

void test('a run that recovery blocks is reported exactly once', async (t) => {
  const db = await database()
  t.after(() => db.destroy())
  const fill = { jobId: '1', requestId: crypto.randomUUID(), kind: 'fill' as const }
  const twice = { jobId: '2', requestId: crypto.randomUUID(), kind: 'capture' as const }
  await enqueue(db, fill)
  await claim(db, fill)
  await enqueue(db, twice)
  await claim(db, twice)
  await db
    .updateTable('jobApplierCodexRuns')
    .set({ state: 'queued' })
    .where('requestId', '=', twice.requestId)
    .execute()
  await claim(db, twice)
  await db.updateTable('jobApplierCodexRuns').set({ updatedAt: 1 }).execute()

  const started: unknown[] = []
  const rpc = { startWorkflow: async (...args: unknown[]) => void started.push(args) }
  const recover = () =>
    recoverCodexTurns.func({ kysely: db } as never, null as never, { rpc } as never)
  const events = () =>
    db
      .selectFrom('jobApplierEvents')
      .select(['eventKey', 'jobId', 'summary'])
      .orderBy('jobId')
      .execute()

  await recover()
  await recover()
  const expected = [
    {
      eventKey: `codex:${fill.requestId}:blocked:1`,
      jobId: '1',
      summary: 'fill · blocked',
    },
    {
      eventKey: `codex:${twice.requestId}:blocked:2`,
      jobId: '2',
      summary: 'capture · blocked',
    },
  ]
  assert.deepEqual(await events(), expected)
  assert.deepEqual(started, [])

  // The run's own workflow may still publish it later.
  await publishCodexOutcome.func({ kysely: db } as never, fill, {} as never)
  assert.deepEqual(await events(), expected)
})
