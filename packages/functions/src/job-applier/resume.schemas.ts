import { z } from 'zod'
export const NoFields = z.object({})
export const ResumeRegion = z.enum(['eu', 'us'])
export const DraftVersion = z.enum(['original', 'eu', 'us'])
export const ResumeView = z.object({
  left: DraftVersion,
  right: DraftVersion,
  mode: z.enum(['left', 'right', 'both']),
})
export const ResumeData = z.object({
  html: z.string(),
  version: z.string(),
  fields: z.record(z.string(), z.string()),
  conflicts: z.array(z.string()),
})
export const GetResumeInput = z.object({ region: ResumeRegion })
export const SaveResumeInput = z.object({
  region: ResumeRegion,
  changes: z.record(z.string().regex(/^t\d+$/), z.array(z.string().max(4000)).length(2)),
})
export const OriginalImage = z.object({ image: z.string() })
