import { z } from 'zod'
export const Subject = z.object({
  jobId: z.string().regex(/^\d{1,24}$/),
  document: z.enum(['us', 'eu', 'us-main', 'eu-main', 'letter']),
})
export const Criterion = z.object({
  text: z.string().min(1),
  quote: z.string().min(1),
  group: z.enum(['core', 'preferred']),
})
export const AssessmentInput = Subject.extend({
  text: z.string().min(1).max(50000).regex(/\S/),
  criteria: z.array(Criterion).min(1).max(200),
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
  revision: z.string(),
  findings: z.array(AssessmentFinding),
  pending: z.boolean(),
})
export const AssessmentResponse = z.object({ review: AssessmentView.nullable() })
export const PendingAssessments = z.object({ requests: z.array(Subject) })
export const NoAssessmentInput = z.object({})
