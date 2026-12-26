import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { KyselyLeaseService, KyselyWorkflowRunService, KyselyWorkflowService } from '@pikku/kysely'
import { createBunSqliteKysely } from '@pikku/kysely-bun-sqlite'
import { sql } from 'kysely'
import type { DB } from '#job-db/schema.gen.js'
import { pikkuServices } from '#pikku/setup'
import '../../.pikku/pikku-bootstrap.gen.js'

type PikkuKysely = ConstructorParameters<typeof KyselyLeaseService>[0]

/**
 * The app's migrations and Pikku's own SQLite store in memory, with the compiled
 * workflows and the app's global middleware. `call` stands in for the functions steps run.
 */
export async function setup(t: TestContext, call: (name: string) => Promise<unknown>) {
  const kysely = createBunSqliteKysely<DB>({ filename: ':memory:' })
  t.after(() => kysely.destroy())
  const migrations = new URL('../../../../db/sqlite/', import.meta.url)
  for (const file of readdirSync(migrations).sort()) {
    const migration = readFileSync(new URL(file, migrations), 'utf8').replace(/--.*$/gm, '')
    for (const statement of migration.split(';').filter((part) => part.trim()))
      await sql.raw(statement).execute(kysely)
  }
  const pikkuKysely = kysely as unknown as PikkuKysely
  const quiet = () => {}
  const standIn = { rpcWithWire: call }
  const jobs = new Set<Promise<unknown>>()
  const open = async () => {
    const store = new KyselyWorkflowService(pikkuKysely, {
      leaseService: new KyselyLeaseService(pikkuKysely),
    })
    await store.init()
    // Runs each job at once in this process, as the app's in-memory queue does.
    const queueService = {
      supportsResults: false,
      add: async (_queue: string, { runId }: { runId: string }) => {
        const job = store.runWorkflowJob(runId, standIn as never).catch(quiet)
        jobs.add(job)
        void job.then(() => jobs.delete(job))
        return runId
      },
    }
    const services = {
      kysely,
      queueService,
      workflowService: store,
      workflowRunService: new KyselyWorkflowRunService(pikkuKysely),
      logger: { info: quiet, warn: quiet, error: quiet, debug: quiet, trace: quiet },
    }
    await pikkuServices(async () => ({}))({} as never, services as never)
    return services
  }
  const services = await open()
  const start = (workflow = 'dispatchCodex', input?: unknown) =>
    services.workflowService.startWorkflow(
      workflow,
      input ?? { jobId: '42', requestId: '00000000-0000-4000-8000-000000000001' },
      { type: 'rpc', id: 'synthetic' },
      standIn as never,
    )
  const settled = async () => {
    while (jobs.size) await Promise.all(jobs)
  }
  return { kysely, services, start, settled, reopen: open }
}

void test('the test database holds the app’s tables and Pikku’s', async (t) => {
  const { kysely } = await setup(t, async () => ({}))
  assert.deepEqual(await kysely.selectFrom('jobApplierPause').selectAll().execute(), [])
  assert.deepEqual(await kysely.selectFrom('workflowRuns').selectAll().execute(), [])
})
