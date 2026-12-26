import { z } from 'zod'
import { Subject } from './assessment.schemas.js'
export const CodexTicket = Subject.pick({ jobId: true }).extend({ requestId: z.string().uuid() })
export const CodexState = z.enum(['queued', 'running', 'done', 'blocked', 'cancelled'])
export const CodexResult = z.object({ state: CodexState })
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
export const CodexStatus = CodexResult.extend({
  progress: FillProgress.optional(),
  idleSeconds: z.number().optional(),
  threadId: z.string().uuid().nullable(),
  reason: z.string().nullable(),
})
export const CodexKind = z.enum(['capture', 'fill', 'lead', 'review', 'download'])
export const CodexRun = CodexTicket.extend({
  kind: CodexKind,
  document: Subject.shape.document.optional(),
})
