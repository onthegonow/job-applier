import {
  VIRTUAL_USER_SIGN_IN_OPT_IN_ENV,
  provisionVirtualUsers,
  resolveVirtualUserSignIn,
} from '@pikku/better-auth'
import { KyselyScopeService } from '@pikku/kysely'
import { pikkuServerLifecycle } from '#pikku/setup'
import {
  virtualUserConfigs,
  virtualUserEnvironments,
} from '#pikku/scenarios/pikku-virtual-users.gen.js'
import { adoptBindingFile } from './job-applier/lead-feed.js'
import { assertDurableStorage, shareDatabase } from './lib/durable-storage.js'
import { previewMode } from './lib/preview.js'
import { shareAccess } from './providers/task-access.js'

export const lifecycle = pikkuServerLifecycle({
  beforeStart: async ({ workflowService, kysely, variables, logger }) => {
    await shareDatabase(kysely, logger)
    // The packaged server is told where to keep its data. `pikku dev` is not.
    const packaged = Boolean(
      (await variables.get('PIKKU_DATA_DIR')) || (await variables.get('PIKKU_DATABASE_FILE')),
    )
    await assertDurableStorage({ workflowService, kysely }, packaged)
    if (!previewMode()) await adoptBindingFile(kysely)
  },
  afterStart: async ({ auth, scopeService, kysely, logger, variables, schedulerService }) => {
    if (previewMode()) {
      logger.info('Preview copy: schedules, recovery and outbound work are off.')
      return
    }
    shareAccess()
    await schedulerService.start()
    await schedulerService
      .scheduleRPC(1, 'recoverCompanyResearch', null)
      .catch((error) => logger.warn('Job records will be indexed on the next schedule.', error))
    await schedulerService
      .scheduleRPC(1, 'recoverLetterPdfs', null)
      .catch((error) =>
        logger.warn('Missing letter PDFs will start at the next launch or save.', error),
      )
    await schedulerService
      .scheduleRPC(1, 'renewSearchIdeas', null)
      .catch((error) => logger.warn('Old suggestions will be renewed at the next launch.', error))
    await schedulerService
      .scheduleRPC(1, 'recoverJobSearch', null)
      .catch((error) => logger.warn('A search goes on at the next schedule.', error))
    await schedulerService
      .scheduleRPC(1, 'recoverClinicSearch', null)
      .catch((error) => logger.warn('A search for clinics goes on at the next schedule.', error))
    await schedulerService
      .scheduleRPC(1, 'recoverRequirements', null)
      .catch((error) => logger.warn('Requirements are read at the next schedule.', error))
    await schedulerService
      .scheduleRPC(1, 'fillApprovedLines', null)
      .catch((error) => logger.warn('Approved résumé lines are kept at the next launch.', error))
    await schedulerService
      .scheduleRPC(1, 'sortMessagesSoon', null)
      .catch((error) => logger.warn('Approved messages are sorted at the next launch.', error))
    await schedulerService
      .scheduleRPC(1, 'suggestRulesSoon', null)
      .catch((error) => logger.warn('New rules are looked for after the next résumé.', error))
    await schedulerService
      .scheduleRPC(1, 'draftOutreachSoon', null)
      .catch((error) => logger.warn('Drafts are written after the next look at LinkedIn.', error))
    await schedulerService
      .scheduleRPC(1, 'recoverPeerStudies', null)
      .catch((error) => logger.warn('Unfinished studies go on with the next schedule.', error))
    const gate = resolveVirtualUserSignIn(await variables.get(VIRTUAL_USER_SIGN_IN_OPT_IN_ENV))
    if (gate.reason !== 'allow-outside-dev-env') {
      return
    }
    if (!auth) {
      throw new Error('Provisioning virtual users needs auth')
    }
    const { created, skipped } = await provisionVirtualUsers(
      {
        auth,
        scopeService:
          scopeService ??
          new KyselyScopeService(
            kysely as unknown as ConstructorParameters<typeof KyselyScopeService>[0],
          ),
        logger,
      },
      {
        virtualUsers: virtualUserConfigs,
        environments: virtualUserEnvironments,
        environment: await variables.get('PIKKU_ENV'),
      },
    )
    logger.info(`virtual users: created ${created}`)
    for (const reason of skipped) {
      logger.warn(reason)
    }
  },
  beforeStop: async ({ schedulerService, backgroundBrowser, openPages, eventHub }) => {
    await openPages.close(eventHub)
    await schedulerService.stop()
    // Quitting it properly saves its sign-ins.
    await backgroundBrowser.stop()
  },
})
