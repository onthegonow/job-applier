import type { SingletonServices } from '#pikku/function'
import { defineVariable } from '#pikku/variables'
import { z } from 'zod'

/** How long approvals are collected, and can be taken back, before anything is sent. */
export const defaultApprovalSeconds = 15

// A string, as the host hands it over. It is parsed below.
export const OutreachApprovalSecondsSchema = z.string().default(String(defaultApprovalSeconds))

defineVariable({
  name: 'outreachApprovalSeconds',
  displayName: 'Outreach Approval Window (seconds)',
  description:
    'How long an approved outreach message can be taken back before it is sent. Defaults to 15.',
  variableId: 'JOB_APPLIER_OUTREACH_APPROVAL_SECONDS',
  schema: OutreachApprovalSecondsSchema,
  optional: true,
})

/** The whole seconds that are configured, or the default for anything else. */
export async function outreachApprovalSeconds(variables: SingletonServices['variables']) {
  const seconds = Number(await variables.get('JOB_APPLIER_OUTREACH_APPROVAL_SECONDS'))
  return Number.isInteger(seconds) && seconds > 0 ? seconds : defaultApprovalSeconds
}
