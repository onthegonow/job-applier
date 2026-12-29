import { z } from 'zod'
import { DecisionDetails } from '../learning/learning.schemas.js'
export const ResumeRegion = z.enum(['eu', 'us'])
export const DraftVersion = z.enum(['eu', 'us', 'eu-main', 'eu-enterprise', 'us-main', 'posting'])
export const ComparisonInput = z.object({
  jobId: z
    .string()
    .regex(/^\d{1,32}$/)
    .optional(),
  /** A résumé for a kind of role, by its ID in the tree. It belongs to no job. */
  fork: z
    .string()
    .regex(/^[\w-]{1,100}$/)
    .optional(),
})
export const ResumeView = z.object({
  left: DraftVersion,
  right: DraftVersion,
  mode: z.enum(['left', 'right', 'both']),
})
export const ComparisonData = ResumeView.extend({
  branches: z.array(ResumeRegion),
  enterprise: z.boolean(),
  /** The résumés for a kind of role, on the page of the main ones. */
  forks: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      region: ResumeRegion,
      /** What it was forked from, the main résumé first. */
      parents: z.array(z.string()),
    }),
  ),
})
export const SaveComparisonInput = ComparisonInput.extend({ view: ResumeView })
export const ResumeData = z.object({
  resolved: z.record(z.string(), z.string()).optional(),
  html: z.string(),
  version: z.string(),
  fields: z.record(z.string(), z.string()),
  conflicts: z.array(z.string()),
  branched: z.boolean(),
})
export const GetResumeInput = ComparisonInput.extend({
  region: ResumeRegion.or(z.literal('eu-enterprise')),
})
export const PreviewResumeInput = GetResumeInput.extend({
  /** The saved text that the page has. A PDF of any other text is refused. */
  fields: ResumeData.shape.fields,
})
export const ResumePdfPreview = z.object({ base64: z.string() })
export const SaveResumeInput = GetResumeInput.extend({
  decisions: z
    .array(
      DecisionDetails.extend({
        field: z.string().regex(/^t\d+(?:b\d+)?$/),
        run: z.string().min(1).max(128),
        reopen: z.boolean(),
      }),
    )
    .max(100)
    .optional(),
  expectedVersion: z.string().optional(),
  decision: z
    .object({
      field: z.string().regex(/^t\d+(?:b\d+)?$/),
      reopen: z.boolean().optional(),
      run: z.string().min(1).max(128),
      version: z.string(),
    })
    .optional(),
  changes: z.record(
    z.string().regex(/^t\d+(?:b\d{0,79}[1-9])?$/),
    z.array(z.string().max(4000)).length(2),
  ),
})
