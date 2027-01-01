import { z } from 'zod'
import { CommentEntry } from '../submissions/review.schemas.js'
import { ComparisonInput } from './resume.schemas.js'
export const AnnotationInput = ComparisonInput.extend({
  document: z.enum(['resume', 'letter']),
  region: z.enum(['us', 'eu', 'eu-enterprise']),
  run: z.string().min(1).max(128),
  save: z
    .object({
      version: z.string(),
      snapshot: z.string().max(2000000),
      /** What was said and decided since the document was opened. Only a job's is recorded. */
      entries: z.array(CommentEntry).max(500).optional(),
    })
    .optional(),
})
export const AnnotationResult = z.object({
  version: z.string(),
  snapshot: z.string(),
  conflict: z.boolean(),
  /** The last markup of an earlier run, while this one has none: the person's open changes go on. */
  earlier: z.string().optional(),
})
