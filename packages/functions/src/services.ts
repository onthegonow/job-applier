import { TypedSecretService } from '#pikku/secrets/pikku-secrets.gen.js'
import { TypedVariablesService } from '#pikku/variables/pikku-variables.gen.js'
import { TemplateEmailService, createInvocationAudit } from '@pikku/core/services'
import * as emails from '@project/emails'
import { createAuditedKysely } from '@pikku/kysely'
import { pikkuServices, pikkuWireServices } from '#pikku/setup'
import { localSheetStore } from './job-applier/local-sheet-store.js'
import { googleSheetsGateway } from './job-applier/google-sheets.js'
import { declareFlagsTo } from './lib/declared-flag-source.js'
import { BackgroundBrowser } from './services/background-browser.js'
import { OpenPages } from './services/open-pages.js'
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
  return {
    config,
    emailService,
    googleSheets,
    catalogSheets: localSheetStore(kysely, googleSheets),
    backgroundBrowser: new BackgroundBrowser(kysely),
    openPages: new OpenPages(),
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
