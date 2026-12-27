import { z } from 'zod'
import { JobId } from '../functions/applications/application-cli.schemas.js'

export const ActionKind = z.enum([
  'sendUncertain',
  'fillInterrupted',
  'approval',
  'submit',
  'nextPage',
  'answers',
  'browserBlocked',
  'downloadBlocked',
  'reviewBlocked',
  'outreachDraft',
  'outreachBlocked',
  'outreachReply',
  'mail',
  'letterPdf',
  'assistantInstall',
  'assistantChoose',
  'assistantCheck',
  'assistantFix',
  'assistantThread',
  'browserTools',
  'mailTools',
  'mailCheck',
])
export const ActionRoute = z.enum([
  '/app',
  '/app/forms',
  '/app/outreach',
  '/app/resume',
  '/app/letters',
  '/app/workflows',
])
/** One thing that waits for the person. It holds IDs and message keys, never private text. */
export const ActionItem = z.object({
  /** The same for the same kind, job, subject and revision, however often the list is read. */
  key: z.string(),
  kind: ActionKind,
  jobId: JobId.nullable(),
  urgency: z.enum(['high', 'medium', 'low']),
  /** Epoch milliseconds. */
  deadline: z.number().int().nullable(),
  /** What stops until the person acts: this job's next step, or all work. */
  blocks: z.enum(['job', 'all']).nullable(),
  /** Something may or may not have gone out. Only the person can tell. */
  unknown: z.boolean(),
  route: ActionRoute,
  /** The item to land on, such as `lead:<id>`. */
  focus: z.string().nullable(),
  tab: z.literal('emails').nullable(),
  /** The message key for the sentence. The button's key adds `_open`. */
  message: z.templateLiteral(['action__', ActionKind]),
  count: z.number().int().optional(),
  /** Epoch milliseconds. */
  firstSeen: z.number().int(),
})
export const ActionsInput = z.object({})
export const ActionList = z.object({ items: z.array(ActionItem) })
