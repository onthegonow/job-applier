import { z } from 'zod'
export const ResumeRegion = z.enum(['eu', 'us'])
export const DraftVersion = z.enum(['eu', 'us', 'eu-main', 'us-main', 'posting'])
export const ComparisonInput = z.object({
  jobId: z
    .string()
    .regex(/^\d{1,32}$/)
    .optional(),
})
export const ResumeView = z.object({
  left: DraftVersion,
  right: DraftVersion,
  mode: z.enum(['left', 'right', 'both']),
})
export const ComparisonData = ResumeView.extend({ branches: z.array(ResumeRegion) })
export const SaveComparisonInput = ComparisonInput.extend({ view: ResumeView })
export const ResumeData = z.object({
  html: z.string(),
  version: z.string(),
  fields: z.record(z.string(), z.string()),
  conflicts: z.array(z.string()),
  branched: z.boolean(),
})
export const GetResumeInput = ComparisonInput.extend({ region: ResumeRegion })
export const SaveResumeInput = GetResumeInput.extend({
  changes: z.record(z.string().regex(/^t\d+$/), z.array(z.string().max(4000)).length(2)),
})
