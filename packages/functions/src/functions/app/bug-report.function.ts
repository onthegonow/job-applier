import { z } from 'zod'
import { pikkuSessionlessFunc } from '#pikku/function'
import { bugReport, markSent } from '../../job-applier/bug-report.js'

export const BugReportInput = z.object({
  goal: z.enum([
    'find-jobs',
    'assess',
    'resume',
    'letter',
    'form',
    'outreach',
    'mail',
    'interviews',
    'sheet',
    'update',
    'other',
  ]),
  runId: z.string().max(100).optional(),
  provider: z.string().max(40).optional(),
})
export const BugReportOutput = z.object({
  to: z.string(),
  subject: z.string(),
  body: z.string(),
  reportKey: z.string(),
  alreadySent: z.boolean(),
})
export const BugReportedInput = z.object({
  reportKey: z.string().regex(/^[A-Za-z0-9._:/-]{1,300}$/),
})
export const BugReportedOutput = z.object({ alreadySent: z.literal(true) })

export const draftBugReport = pikkuSessionlessFunc({
  description:
    'Write the exact bug report email for the person to read. It sends nothing and holds only names and codes from this app.',
  auth: false,
  readonly: true,
  input: BugReportInput,
  output: BugReportOutput,
  func: async ({ kysely, workflowRunService }, input) =>
    bugReport({ kysely, workflowRunService }, input),
})

export const markBugReported = pikkuSessionlessFunc({
  description:
    'Remember that the person sent this report, so the same fault is not reported again.',
  auth: false,
  input: BugReportedInput,
  output: BugReportedOutput,
  func: async ({ kysely }, { reportKey }) => {
    await markSent({ kysely }, reportKey)
    return { alreadySent: true as const }
  },
})
