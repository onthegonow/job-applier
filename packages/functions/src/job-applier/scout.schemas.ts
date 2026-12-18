import { CompanySources } from './company.schemas.js'
import { z } from 'zod'

export const linkedInJobUrl = /^https:\/\/www\.linkedin\.com\/jobs\/view\/([0-9]+)\/?$/
export const jobIdPattern = /^[0-9]+$/

export const capturedPostingSchema = z.object({
  url: z.string().regex(linkedInJobUrl),
  title: z.string().trim().min(1).max(400),
  header: z.string().min(1).max(1_200),
  html: z.string().min(1).max(512_000),
  body: z.string().min(300).max(512_000),
})

export const postingReviewSchema = z.object({
  location: z.string().min(1),
  market: z.string().min(1),
  mode: z.string().min(1),
  age: z.string().min(1),
  tags: z.array(z.string().min(1)),
  fit: z.number().int().min(1).max(5),
  reason: z.string().trim().min(1),
  check: z.string(),
  pay: z.string().nullish(),
  direct: z.number().int().nonnegative().nullish(),
  contact: z.string().nullish(),
  mutual: z.number().int().nonnegative().nullish(),
  companySources: CompanySources.optional(),
  fundingEvidence: z.string().nullish(),
  track: z.boolean().optional(),
})

export const reviewMapSchema = z.record(z.string().regex(jobIdPattern), postingReviewSchema)
export type CapturedPosting = z.infer<typeof capturedPostingSchema>
export type PostingReview = z.infer<typeof postingReviewSchema>
const cellSchema = z.object({
  userEnteredValue: z
    .object({
      stringValue: z.string().optional(),
      numberValue: z.number().optional(),
      boolValue: z.boolean().optional(),
      formulaValue: z.string().optional(),
    })
    .optional(),
  userEnteredFormat: z
    .object({ textFormat: z.object({ link: z.object({ uri: z.string() }) }) })
    .optional(),
})
const rangeSchema = z.object({
  sheetId: z.number().int().nonnegative(),
  startRowIndex: z.number().int().nonnegative(),
  endRowIndex: z.number().int().nonnegative(),
  startColumnIndex: z.number().int().nonnegative(),
  endColumnIndex: z.number().int().nonnegative(),
})
const writeRequestSchema = z.object({
  updateCells: z.object({
    range: rangeSchema,
    rows: z.array(z.object({ values: z.array(cellSchema) })),
    fields: z.string(),
  }),
})
const sortRequestSchema = z.object({
  sortRange: z.object({
    range: rangeSchema,
    sortSpecs: z.array(
      z.object({
        dimensionIndex: z.number().int(),
        sortOrder: z.enum(['ASCENDING', 'DESCENDING']),
      }),
    ),
  }),
})

export const trackerPlanSchema = z.object({
  writes: z.array(writeRequestSchema),
  sort: z.array(sortRequestSchema),
})

export type Cell = z.infer<typeof cellSchema>
export type TrackerPlan = z.infer<typeof trackerPlanSchema>
