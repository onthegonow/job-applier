import { z } from 'zod'
export const JobId = z.string().regex(/^\d+$/)
export const JobKey = z.object({ id: JobId })
export const LetterRegion = z.enum(['US', 'EU'])
export const ListLetterInput = z.object({})
export const LetterCatalog = z.object({
  jobs: z.array(
    z.object({
      id: JobId,
      company: z.string(),
      title: z.string(),
      market: z.string().optional().nullable(),
      region: z.enum(['', 'EU', 'US']),
      drafted: z.boolean(),
    }),
  ),
})
export const ArchiveDocument = z.object({ html: z.string() })
export const LetterCommand = z.object({
  id: JobId,
  action: z.enum(['open', 'save']),
  region: LetterRegion.optional(),
  version: z.string().optional(),
  text: z.string().max(12000).optional(),
  /** The generation whose changes the page shows, and whether some still wait for the person. */
  run: z.string().optional(),
  open: z.boolean().optional(),
})
const FromJob = z
  .array(z.object({ text: z.string(), from: z.string(), earlier: z.string().optional() }))
  .optional()
export const LetterDraft = z.object({
  /** The letter that was last generated. While `open`, it stands as suggestions on the text. */
  generated: z
    .object({
      ...{ run: z.string(), text: z.string(), open: z.boolean() },
      ...{ reused: FromJob, adapted: FromJob },
    })
    .optional(),
  edited: z.boolean().optional(),
  region: LetterRegion,
  source: z.string(),
  checked: z.string(),
  contact: z.object({
    name: z.string(),
    email: z.string(),
    website: z.string(),
    phone: z.string().optional(),
  }),
  company: z.string(),
  title: z.string(),
  saved: z.string(),
  text: z.string(),
  date: z.string(),
  version: z.string(),
  stale: z.boolean(),
})
export const PrintLetterInput = z.object({
  id: JobId,
  action: z.enum(['preview', 'export']),
  version: z.string(),
})
export const PrintLetterOutput = z.object({ base64: z.string() })

export const LetterPdfTicket = JobKey.extend({ version: z.string().regex(/^[0-9a-f]{64}$/) })
export const LetterPdfResult = z.object({ state: z.enum(['skipped', 'ready']) })
