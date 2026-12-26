import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { InMemoryWorkflowService } from '@pikku/core/services/in-memory-workflow'
import { KyselyLeaseService, KyselyWorkflowService } from '@pikku/kysely'
import { createBunSqliteKysely } from '@pikku/kysely-bun-sqlite'
import { sql, type Kysely } from 'kysely'
import type { DB } from '#job-db/schema.gen.js'
import { assertDurableStorage } from '../../src/lib/durable-storage.js'

const refused = {
  message: 'Job Applier cannot save its work, so it did not start. Your data has not been changed.',
}

async function database(t: TestContext, leaseTable: boolean) {
  const kysely = createBunSqliteKysely<DB>({ filename: ':memory:' })
  t.after(() => kysely.destroy())
  if (leaseTable) {
    const migration = readFileSync(
      new URL('../../../../db/sqlite/0009-pikku-runtime.sql', import.meta.url),
      'utf8',
    )
    const create = migration.split(';').find((part) => part.includes('create table "pikku_lease"'))
    assert.ok(create)
    await sql.raw(create).execute(kysely)
  }
  return kysely
}

function saved(app: Kysely<DB>) {
  // Pikku types its own tables only, as with the scope service in lifecycle.ts.
  const kysely = app as unknown as ConstructorParameters<typeof KyselyLeaseService>[0]
  return new KyselyWorkflowService(kysely, { leaseService: new KyselyLeaseService(kysely) })
}

void test('the packaged app refuses to start when workflows are kept in memory', async (t) => {
  const kysely = await database(t, true)
  await assert.rejects(
    assertDurableStorage({ workflowService: new InMemoryWorkflowService(), kysely }, true),
    refused,
  )
  await assert.rejects(assertDurableStorage({ workflowService: undefined, kysely }, true), refused)
})

void test('the packaged app refuses to start without the lease table', async (t) => {
  const kysely = await database(t, false)
  await assert.rejects(
    assertDurableStorage({ workflowService: saved(kysely), kysely }, true),
    refused,
  )
})

void test('the packaged app starts when workflows and leases are saved', async (t) => {
  const kysely = await database(t, true)
  await assert.doesNotReject(assertDurableStorage({ workflowService: saved(kysely), kysely }, true))
})

void test('development may keep workflows in memory', async (t) => {
  const kysely = await database(t, false)
  await assert.doesNotReject(
    assertDurableStorage({ workflowService: new InMemoryWorkflowService(), kysely }, false),
  )
})
