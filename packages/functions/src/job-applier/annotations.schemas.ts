import { z } from 'zod'
import { ComparisonInput } from './resume.schemas.js'
export const AnnotationInput = ComparisonInput.extend({
  document: z.enum(['resume', 'letter']),
  region: z.enum(['us', 'eu', 'eu-enterprise']),
  run: z.string().min(1).max(128),
  save: z.object({ version: z.string(), snapshot: z.string().max(2000000) }).optional(),
})
export const AnnotationResult = z.object({
  version: z.string(),
  snapshot: z.string(),
  conflict: z.boolean(),
})
