import { z } from 'zod'
import { pikkuSessionlessFunc, pikkuVoidFunc } from '#pikku/function'
import { bugReport, deliverReport, keepReport } from '../../job-applier/bug-report.js'
import { nextRun } from '../../lib/start-once.js'

export const BugReportInput = z.object({
  goal: z
    .enum([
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
    ])
    .optional(),
  runId: z.string().max(100).optional(),
})
export const BugReportOutput = z.object({
  details: z.string(),
  reportKey: z.string(),
  alreadySent: z.boolean(),
})
export const SendBugReportInput = z.object({
  reportId: z.uuid(),
  text: z.string().trim().min(1).max(5000),
  details: z.string().max(10_000).optional(),
  reportKey: z
    .string()
    .regex(/^[A-Za-z0-9._:/-]{1,300}$/)
    .optional(),
})
export const BugReportSent = z.object({ sent: z.boolean() })
export const BugReportId = SendBugReportInput.pick({ reportId: true })

export const draftBugReport = pikkuSessionlessFunc({
  description:
    'Write the details of a bug report for the person to read. It sends nothing and holds only names and codes from this app.',
  auth: false,
  readonly: true,
  input: BugReportInput,
  output: BugReportOutput,
  func: async ({ kysely, workflowService, workflowRunService }, input) =>
    bugReport({ kysely, workflowService, workflowRunService }, input),
})

export const sendBugReport = pikkuSessionlessFunc({
  description:
    'Keep a bug report the person approved, then send it to the owner of Job Applier. One that does not arrive is sent again until it does.',
  auth: false,
  tags: ['outbound'],
  input: SendBugReportInput,
  output: BugReportSent,
  func: async ({ kysely, logger }, { reportId, reportKey, text, details }, { rpc }) => {
    const body = details ? `${text}\n\n${details}` : text
    await keepReport({ kysely }, { reportId, reportKey, body })
    // Tried here first, so the person sees that it arrived, even while work is paused.
    const sent = await deliverReport({ kysely, logger }, reportId)
    if (!sent)
      await rpc
        .invoke('resendBugReports')
        .catch((error: unknown) =>
          logger.warn('The hourly check will send this bug report.', error as Error),
        )
    return { sent }
  },
})

export const deliverBugReport = pikkuSessionlessFunc({
  description: 'Hand one kept bug report to the update server. Safe to repeat.',
  auth: false,
  tags: ['outbound'],
  input: BugReportId,
  output: BugReportSent,
  func: async ({ kysely, logger }, { reportId }) => ({
    sent: await deliverReport({ kysely, logger }, reportId),
  }),
})

export const resendBugReports = pikkuVoidFunc({
  description: 'Start or join a delivery for every bug report that has not arrived.',
  func: async ({ kysely, workflowService }, _input, { rpc }) => {
    const waiting = await kysely
      .selectFrom('jobApplierBugReports')
      .select('reportId')
      .where('sentMs', 'is', null)
      .orderBy('createdMs')
      .limit(20)
      .execute()
    for (const { reportId } of waiting) {
      const next = await nextRun(
        { kysely, workflowService },
        { workflow: 'resendBugReport', key: 'bug-report:' + reportId, again: 'when-finished' },
      )
      if (!next.start) continue
      try {
        await rpc.startWorkflow('resendBugReport', { reportId }, next.start)
      } catch (error) {
        // Another caller started this same run first.
        if (!(await workflowService?.getRun(next.runId))) throw error
      }
    }
  },
})
