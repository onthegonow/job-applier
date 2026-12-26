import { z } from 'zod'
import { Subject } from './assessment.schemas.js'
import { FillVerification } from './tracker.schemas.js'
export const TurnRequest = Subject.pick({ jobId: true }).extend({ requestId: z.string().uuid() })
export const TurnState = z.object({
  state: z.enum(['queued', 'running', 'done', 'blocked', 'cancelled']),
})
export const TurnTicket = TurnRequest.extend({ attempt: z.number().int().positive() })
export const TurnClaim = z.object({
  turn: z.enum(['mine', 'wait', 'over']),
  attempt: z.number().int().optional(),
  /** A review is a text task, so it goes to the assistant the person chose. */
  review: z.boolean().optional(),
})
// Pikku stores step results: IDs and counts only, never answers, quotes or drafts.
export const TurnReceipt = z.object({
  fields: z.number().int().optional(),
  verification: FillVerification.optional(),
})
export const TurnResult = TurnTicket.extend({ receipt: TurnReceipt })
export const ReviewTurn = TurnTicket.extend({ provider: z.string() })
export const ReviewProgress = z.object({ done: z.boolean() })
export const TurnFailure = TurnTicket.extend({ message: z.string() })
export const FieldIssue = z.enum([
  'browser',
  'interactionLimit',
  'validation',
  'unavailable',
  'mismatch',
  'upload',
  'fileAccess',
])
export const FieldReport = z
  .object({
    number: z.number().int().positive(),
    state: z.enum(['filled', 'existing', 'error']),
    issue: FieldIssue.optional(),
  })
  .strict()
export const FillProgress = z.object({
  activityAt: z.number(),
  fields: z.array(
    z.object({
      number: z.number().int().positive(),
      state: z.enum(['waiting', 'filling', 'retrying', 'filled', 'existing', 'error']),
      attempts: z.number().int(),
      issue: FieldIssue.optional(),
    }),
  ),
})
export const CodexStatus = TurnState.extend({
  progress: FillProgress.optional(),
  idleSeconds: z.number().optional(),
  threadId: z.string().uuid().nullable(),
  reason: z.string().nullable(),
  /** The name of the assistant that has this review. */
  assistant: z.string().optional(),
  /** Epoch milliseconds, when a usage limit's reset time is known. */
  resumeAt: z.number().optional(),
})
export const CodexKind = z.enum(['capture', 'fill', 'lead', 'review', 'download'])
export const CodexRun = TurnRequest.extend({
  kind: CodexKind,
  document: Subject.shape.document.optional(),
})
