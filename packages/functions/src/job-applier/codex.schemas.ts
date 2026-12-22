import { z } from 'zod'
import { Subject } from './assessment.schemas.js'
export const CodexTicket = Subject.pick({ jobId: true }).extend({ requestId: z.string().uuid() })
export const CodexState = z.enum(['queued', 'running', 'done', 'blocked', 'cancelled'])
export const CodexResult = z.object({ state: CodexState })
export const CodexStatus = CodexResult.extend({
  threadId: z.string().uuid().nullable(),
  reason: z.string().nullable(),
})
export const CodexKind = z.enum(['capture', 'fill', 'lead', 'review'])
export const CodexRun = CodexTicket.extend({
  kind: CodexKind,
  document: Subject.shape.document.optional(),
})

export const BraveDecision = CodexTicket.extend({
  challenge: z.string().uuid(),
  allow: z.boolean(),
})
