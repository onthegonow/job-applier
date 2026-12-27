import { TypedSecretService } from '#pikku/secrets/pikku-secrets.gen.js'
import { TypedVariablesService } from '#pikku/variables/pikku-variables.gen.js'
import { TemplateEmailService, createInvocationAudit } from '@pikku/core/services'
import * as emails from '@project/emails'
import { createAuditedKysely } from '@pikku/kysely'
import { pikkuServices, pikkuWireServices } from '#pikku/setup'
import { localSheetStore } from './job-applier/local-sheet-store.js'
import { googleSheetsGateway } from './job-applier/google-sheets.js'
import { requirementExtractor } from './job-applier/requirements.js'
import { declareFlagsTo } from './lib/declared-flag-source.js'
import { BackgroundBrowser } from './services/background-browser.js'
import { holdBackgroundWork } from './lib/preview-guard.js'
import { previewMode } from './lib/preview.js'

export const createSingletonServices = pikkuServices(async (config, existingServices) => {
  // The host starts cron right after this returns, before any lifecycle hook.
  if (previewMode()) holdBackgroundWork(existingServices)
  const { kysely, featureFlags } = existingServices
  const secrets = new TypedSecretService(existingServices.secrets)
  const variables = new TypedVariablesService(existingServices.variables)
  if (!kysely) throw new Error('The Pikku host must provide Kysely')
  if (featureFlags) declareFlagsTo(featureFlags)
  const emailService = new TemplateEmailService<emails.EmailTemplateRef>({
    emails,
    delegate: existingServices.messaging?.email,
  })
  const sheetsToken = (await secrets.getSecret('JOB_APPLIER_GOOGLE_ACCESS_TOKEN'))?.reveal()
  const googleSheets = sheetsToken ? googleSheetsGateway(sheetsToken) : undefined
  const modelUrl = await variables.get('JOB_APPLIER_LLM_URL')
  const model = await variables.get('JOB_APPLIER_LLM_MODEL')
  const modelKey =
    modelUrl && model ? (await secrets.getSecret('JOB_APPLIER_LLM_API_KEY'))?.reveal() : undefined
  const requirementsModel =
    modelUrl && model ? requirementExtractor(modelUrl, model, modelKey) : undefined
  return {
    config,
    emailService,
    googleSheets,
    catalogSheets: localSheetStore(kysely, googleSheets),
    requirementsModel,
    backgroundBrowser: new BackgroundBrowser(kysely),
  }
})

export const createWireServices = pikkuWireServices(async (singletonServices, wire) => {
  if (!singletonServices.audit) {
    return {}
  }
  const auditLog = createInvocationAudit(singletonServices.audit, wire)
  // auditLog is ALWAYS injected, but `auditLog.write(...)` only PERSISTS when this
  // function set `audit: true` — createInvocationAudit gates on wire.audit, so
  // without it write() is a warn-only no-op (see @pikku/core audit-service.ts).
  // `auditLog.config` is set ONLY when audit: true is on, and when it is, ALSO wrap
  // kysely so every query is captured and the runner flushes the buffer on close.
  // Without audit: true, leave the plain kysely untouched — no per-query overhead.
  if (!auditLog.config) {
    return { auditLog }
  }
  return {
    auditLog,
    kysely: createAuditedKysely(singletonServices.kysely, { audit: auditLog }),
  }
})
