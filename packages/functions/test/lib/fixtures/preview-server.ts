// Starts the app in the order of Pikku's generated server entry (generateEntrySource
// in @pikku/deploy-standalone), with recorders in place of every way out.
// The event hub is left out because it only serves open browser pages.
// On SIGUSR2 a preview starts once more on the same data, as the app that it is a copy of.
import { recordOutbound } from './record-outbound.js'
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { ConsoleLogger, InMemoryTriggerSourceStore } from '@pikku/core/services'
import { LocalContent } from '@pikku/core/services/local-content'
import { InMemoryQueueService } from '@pikku/core/services/in-memory-queue'
import { InMemoryTriggerService } from '@pikku/core/services/in-memory-trigger'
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
import { previewMarker, previewMode } from '../../../src/lib/preview.js'
import '../../../.pikku/pikku-bootstrap.gen.js'

const config = await createConfig()
const logger = new ConsoleLogger()

async function start() {
  const schedulerService = new InMemorySchedulerService()
  const queueService = new InMemoryQueueService()
  const triggerService = new InMemoryTriggerService()
  const kysely = createBunSqliteKysely<DB>({
    filename: process.env.PIKKU_DATABASE_FILE!,
    plugins: [createCoercionPlugin({ map: coercionMap })],
  })
  const runtime = kysely as unknown as ConstructorParameters<typeof KyselyLeaseService>[0]
  const leaseService = new KyselyLeaseService(runtime)
  await leaseService.init()
  const workflowService = new KyselyWorkflowService(runtime, { leaseService })
  const workflowRunService = new KyselyWorkflowRunService(runtime)
  await workflowService.init()
  workflowService.wireQueueWorkers()

  // The packaged app always has a key. Tests about files give one.
  const signingKey = process.env.PIKKU_CONTENT_SIGNING_KEY
  const contentConfig = signingKey && {
    localFileUploadPath: process.env.PIKKU_DATA_DIR + '/content',
    uploadUrlPrefix: '/upload',
    assetUrlPrefix: '/content',
    sizeLimit: '10mb',
  }
  const content = contentConfig ? new LocalContent(contentConfig, logger, signingKey) : undefined

  const services = await createSingletonServices(config, {
    logger,
    kysely,
    schedulerService,
    queueService,
    workflowService,
    workflowRunService,
    triggerService,
    triggerSourceStore: new InMemoryTriggerSourceStore(),
    ...(content && { content }),
  } as unknown as Parameters<typeof createSingletonServices>[1])
  pikkuState(null, 'package', 'singletonServices', services)
  const server = new PikkuBunServer(
    {
      ...config,
      // Any free port, unless the caller has to know it first.
      port: Number(process.env.API_PORT ?? 0),
      hostname: '127.0.0.1',
      ...(contentConfig && { content: contentConfig }),
    },
    logger,
    content && { localContent: content },
  )
  await server.init()
  await services.schedulerService?.start()
  await triggerService.start()
  await lifecycle.beforeStart?.(services)
  await server.start()
  await lifecycle.afterStart?.(services)
  services.workflowService?.startRecovery?.()
  // The schedules that will run. None of them has to come due for a test to see them.
  const armed = Object.keys(await schedulerService.getTaskRuns()).sort()
  process.stdout.write('ARMED ' + JSON.stringify(armed) + '\n')
  process.stdout.write('READY ' + server.port + '\n')
  return async () => {
    await server.stop()
    await kysely.destroy()
  }
}

const stop = await start()
const goLive = async () => {
  await stop()
  rmSync(join(process.env.JOB_APPLIER_ROOT!, previewMarker))
  delete process.env.JOB_APPLIER_PREVIEW
  recordOutbound()
  await start()
}
// `live-server.ts` loads this file too, and gives the signal a meaning of its own.
if (previewMode()) process.once('SIGUSR2', () => void goLive())
