import { z } from 'zod'
import { Subject } from './assessment.schemas.js'
export const TurnRequest = Subject.pick({ jobId: true }).extend({ requestId: z.string().uuid() })
export const TurnState = z.object({
  state: z.enum(['queued', 'running', 'done', 'blocked', 'cancelled']),
})
export const TurnTicket = TurnRequest.extend({ attempt: z.number().int().positive() })
export const TurnClaim = z.object({
  turn: z.enum(['mine', 'wait', 'over']),
  attempt: z.number().int().optional(),
})
// Pikku stores step results: IDs and numbers only, never answers, quotes or drafts.
export const AssignedTurn = TurnTicket.extend({
  provider: z.string(),
  /** Form entry. It is asked once, so no wait for a usage limit asks it again. */
  once: z.boolean().optional(),
})
export const StartedTurn = AssignedTurn.extend({ version: z.number().int().optional() })
export const TurnProgress = z.object({
  done: z.boolean(),
  /** Its browser could not do it and nothing was begun, so it goes on in another one. */
  moves: z.boolean(),
})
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
  /** The name of the assistant that has this request. */
  assistant: z.string().optional(),
  /** Epoch milliseconds, when a usage limit's reset time is known. */
  resumeAt: z.number().optional(),
})
export const CodexKind = z.enum(['capture', 'fill', 'lead', 'review', 'download'])
export const CodexRun = TurnRequest.extend({
  kind: CodexKind,
  document: Subject.shape.document.optional(),
})
