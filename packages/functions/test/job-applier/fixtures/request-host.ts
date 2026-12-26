// The app's server in the order of Pikku's generated entry, on a temporary database.
// It runs in that database's folder. host.json there may name `dieAt`, <function>:<before|after>:
// that kills the process there, like a crash, with no cleanup.
import { ConsoleLogger, InMemoryTriggerSourceStore } from '@pikku/core/services'
import { InMemoryQueueService } from '@pikku/core/services/in-memory-queue'
import { InMemoryTriggerService } from '@pikku/core/services/in-memory-trigger'
import { runScheduledTask } from '@pikku/core/scheduler'
import { pikkuState } from '@pikku/core/state'
import {
  KyselyLeaseService,
  KyselyWorkflowRunService,
  KyselyWorkflowService,
  createCoercionPlugin,
} from '@pikku/kysely'
import { createBunSqliteKysely } from '@pikku/kysely-bun-sqlite'
import { InMemorySchedulerService } from '@pikku/schedule'
import { PikkuBunServer } from '@pikku/bun-server'
import { coercionMap } from '#job-db/coercion.gen.js'
import type { DB } from '#job-db/schema.gen.js'
import { createConfig } from '../../../src/config.js'
import { createSingletonServices } from '../../../src/services.js'
import { lifecycle } from '../../../src/lifecycle.js'
import '../../../.pikku/pikku-bootstrap.gen.js'

const { default: settings } = (await import(process.cwd() + '/host.json')) as {
  default: { dieAt?: string; checkOften?: boolean }
}
const [name, moment] = (settings.dieAt ?? '').split(':')
if (name) {
  const target = pikkuState(null, 'function', 'functions').get(name) as unknown as {
    func: (...args: unknown[]) => Promise<unknown>
  }
  const work = target.func
  target.func = async (...args) => {
    if (moment === 'before') process.kill(process.pid, 'SIGKILL')
    await work(...args)
    process.kill(process.pid, 'SIGKILL')
  }
}
const config = await createConfig()
const logger = new ConsoleLogger()
const kysely = createBunSqliteKysely<DB>({
  filename: 'data/pikku.db',
  plugins: [createCoercionPlugin({ map: coercionMap })],
})
const runtime = kysely as unknown as ConstructorParameters<typeof KyselyLeaseService>[0]
const leaseService = new KyselyLeaseService(runtime)
await leaseService.init()
const workflowService = new KyselyWorkflowService(runtime, { leaseService })
await workflowService.init()
workflowService.wireQueueWorkers()
const services = await createSingletonServices(config, {
  logger,
  kysely,
  schedulerService: new InMemorySchedulerService(),
  queueService: new InMemoryQueueService(),
  workflowService,
  workflowRunService: new KyselyWorkflowRunService(runtime),
  triggerService: new InMemoryTriggerService(),
  triggerSourceStore: new InMemoryTriggerSourceStore(),
} as unknown as Parameters<typeof createSingletonServices>[1])
pikkuState(null, 'package', 'singletonServices', services)
const server = new PikkuBunServer({ ...config, port: 0, hostname: '127.0.0.1' }, logger)
await server.init()
await services.schedulerService?.start()
await lifecycle.beforeStart?.(services)
await server.start()
await lifecycle.afterStart?.(services)
services.workflowService?.startRecovery?.()
process.stdout.write('READY ' + server.port + '\n')
// The one-minute schedule, only faster.
if (settings.checkOften)
  setInterval(() => void runScheduledTask({ name: 'startSavedRequests' }).catch(() => {}), 2000)
