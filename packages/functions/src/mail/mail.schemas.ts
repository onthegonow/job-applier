import { z } from 'zod'
import { JobId } from '../functions/applications/application-cli.schemas.js'

export const MailItemKind = z.enum([
  'receipt',
  'interview_requested',
  'interview_scheduled',
  'interview_cancelled',
  'offer',
  'rejection',
  'recruiter',
  'accepted',
  'message',
  'other',
])
export const MailDirection = z.enum(['received', 'sent'])
export const MailState = z.enum(['filed', 'review', 'dismissed'])
export const MovesForward = z.enum(['yes', 'no', 'unclear'])
export const MailItem = z.object({
  messageId: z.string().min(1).max(200),
  threadId: z.string().min(1).max(200),
  direction: MailDirection,
  sentAt: z.number().int().nonnegative(),
  sender: z.string().max(500),
  subject: z.string().max(1000),
  kind: MailItemKind,
  summary: z.string().trim().min(1).max(280),
  jobId: JobId.nullable(),
  candidates: z.array(JobId).max(5),
  state: MailState,
  movesForward: MovesForward,
  /** True when the app found the agent's quote in the message itself. */
  quoteChecked: z.boolean().default(false),
  /** The outreach contact it is from or about. */
  contact: z.string().max(1000).nullable().default(null),
})
export type MailItem = z.infer<typeof MailItem>
