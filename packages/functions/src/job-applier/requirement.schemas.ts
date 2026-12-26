import { z } from 'zod'

export const RequirementImportance = z.enum(['required', 'preferred', 'unspecified'])
export const RequirementKind = z.enum(['qualification', 'responsibility', 'logistics'])
export const RequirementQuote = z.object({
  id: z.string(),
  text: z.string(),
  quote: z.string(),
  importance: RequirementImportance,
  kind: RequirementKind,
  rank: z.number().int().positive().optional(),
})

export const JobRequirements = z.object({
  jobId: z.string(),
  sourceHash: z.string(),
  status: z.enum(['not-analyzed', 'ready', 'stale']),
  requirements: z.array(RequirementQuote),
})

export const AnalyzeJobInput = z.object({ jobId: z.string().regex(/^\d{1,24}$/) })
export const ReviewJobRequirementInput = AnalyzeJobInput.extend({
  source: z.enum(['tracker', 'manual']).optional(),
})
export const RequirementCheckpoint = z.object({
  status: z.enum(['ready', 'needs-configuration']),
  sourceHash: z.string().optional(),
  count: z.number().int().nonnegative(),
})

export const SelectedJobsInput = z.object({})
export const SelectedJobsOutput = z.object({
  jobs: z.array(z.object({ id: z.string(), title: z.string(), company: z.string() })),
})

export const Extraction = z.object({
  requirements: z
    .array(
      z.object({
        text: z.string().trim().min(4).max(400),
        quote: z.string().trim().min(4).max(1800),
        importance: RequirementImportance,
        kind: RequirementKind,
        existingId: z.string().nullable().optional(),
      }),
    )
    .max(100),
})

export const ExtractionRequest = AnalyzeJobInput.extend({
  checkedJobId: z.string(),
  sourceHash: z.string(),
  extraction: Extraction,
})
export const RankingExample = z.object({
  title: z.string(),
  orderedRequirements: z.array(z.string()),
})
export const PostingContext = AnalyzeJobInput.extend({
  rankingExample: RankingExample.optional(),
  rankingGuidance: z.string(),
  sourceHash: z.string(),
  posting: z.string(),
  catalog: z.array(z.object({ id: z.string(), text: z.string() })),
  status: z.string(),
})

export const RankRequirements = AnalyzeJobInput.extend({
  sourceHash: z.string(),
  previous: z.array(z.string()).max(500),
  order: z.array(z.string()).min(1).max(500),
})
