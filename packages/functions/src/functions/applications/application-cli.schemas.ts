import { z } from 'zod'

export const JobId = z.string().regex(/^\d{1,32}$/)
export const ResumeRegion = z.enum(['EU', 'US'])
export const ApprovedHash = z.string().regex(/^[\da-f]{64}$/)

export const BuildResumeInput = z.object({ region: ResumeRegion.optional() })
export const BuildResumeOutput = z.object({ files: z.array(z.string()) })
export const JobInput = z.object({ id: JobId })
export const PrepareInput = JobInput.extend({ region: ResumeRegion.optional() })
export const AttemptInput = JobInput.extend({ approvedHash: ApprovedHash })

export const ApplicationReviewOutput = z.object({
  id: JobId,
  company: z.string(),
  position: z.string(),
  listing: z.string(),
  application: z.string().nullable(),
  region: ResumeRegion,
  archive: z.string(),
  archiveSha256: z.string().optional(),
  pdf: z.string(),
  sha256: ApprovedHash,
  source: z.string(),
  resumeSha256: ApprovedHash,
  letterVersion: z.string().optional(),
  letter_editor: z.string().optional(),
  letter_warning: z.string().optional(),
})

export const LetterExportOutput = z.object({
  pdf: z.string(),
  sha256: ApprovedHash,
  version: z.string(),
  region: ResumeRegion,
  source: z.string(),
})

export const AttemptOutput = z.object({ result: z.enum(['pending', 'submitted']) })
