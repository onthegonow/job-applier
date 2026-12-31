import type { TestContext } from 'node:test'
import { KyselyLeaseService, KyselyWorkflowRunService, KyselyWorkflowService } from '@pikku/kysely'
import { pikkuServices } from '#pikku/setup'
import { freshDatabase } from './synthetic.js'
import '../../../.pikku/pikku-bootstrap.gen.js'

type PikkuKysely = ConstructorParameters<typeof KyselyLeaseService>[0]

/**
 * The app's migrations and Pikku's own SQLite store, with the compiled
 * workflows and the app's global middleware. `call` stands in for the functions steps run.
 */
export async function setup(t: TestContext, call: (name: string) => Promise<unknown>) {
  const kysely = await freshDatabase()
  t.after(() => kysely.destroy())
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
