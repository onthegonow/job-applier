import { z } from 'zod'
export const Subject = z.object({
  jobId: z.string().regex(/^\d{1,24}$/),
  document: z.enum(['us', 'eu', 'us-main', 'eu-main', 'eu-enterprise', 'letter']),
})
export const Criterion = z.object({
  text: z.string().min(1),
  quote: z.string().min(1),
  group: z.enum(['core', 'preferred']),
})
export const Citation = z.object({
  criterion: Criterion,
  quote: z.string().min(1).max(50000).regex(/\S/),
  start: z.number().int().nonnegative(),
})
export const Citations = z.array(Citation)
export const CitationChange = Subject.extend({
  action: z.enum(['add', 'remove']),
  citation: Citation,
  text: z.string().max(50000).optional(),
})
export const AssessmentInput = Subject.extend({
  /** The saved revision of the document that `text` is from, when the app took it from there. */
  version: z.string().optional(),
  text: z.string().min(1).max(50000).regex(/\S/),
  criteria: z.array(Criterion).min(1).max(200),
})
export const RequestAssessment = AssessmentInput.extend({
  /** Leaves an assessment that is there as it is. */
  onlyFirst: z.boolean().optional(),
})
export const AssessmentFinding = z.object({
  number: z.number().int().positive(),
  status: z.enum(['covered', 'partial', 'missing']),
  reason: z.string().max(1200),
  quotes: z.array(z.string().trim().min(1)).max(12),
})
export const AssessmentResult = Subject.extend({
  revision: z.string(),
  findings: z.array(AssessmentFinding),
})
export const AssessmentView = AssessmentInput.extend({
  bodyOnly: z.boolean().optional(),
  criteria: z
    .array(Criterion.extend({ priorityQuotes: z.array(z.string()).optional() }))
    .min(1)
    .max(200),
  revision: z.string(),
  findings: z.array(AssessmentFinding),
  pending: z.boolean(),
  /** An assistant answers it, so a request that was never queued is queued again. */
  dispatch: z.literal('background').optional(),
})
export const AssessmentResponse = z.object({
  review: AssessmentView.nullable(),
  citations: Citations,
})
export const PendingAssessments = z.object({ requests: z.array(Subject) })
export const NoAssessmentInput = z.object({})
