import { z } from 'zod'

export const RequirementImportance = z.enum(['required', 'preferred', 'unspecified'])
export const RequirementKind = z.enum(['qualification', 'responsibility', 'logistics'])
export const RequirementQuote = z.object({
  id: z.string(),
  text: z.string(),
  quote: z.string(),
  importance: RequirementImportance,
  kind: RequirementKind,
})

export const JobRequirements = z.object({
  jobId: z.string(),
  sourceHash: z.string(),
  status: z.enum(['not-analyzed', 'ready', 'stale']),
  requirements: z.array(RequirementQuote),
})

export const AnalyzeJobInput = z.object({ jobId: z.string().regex(/^\d{1,24}$/) })
export const RequirementCheckpoint = z.object({
  status: z.enum(['ready', 'needs-configuration']),
  sourceHash: z.string().optional(),
  count: z.number().int().nonnegative(),
})

export const SelectedJobsInput = z.object({})
export const SelectedJobsOutput = z.object({
  jobs: z.array(z.object({ id: z.string(), title: z.string(), company: z.string() })),
})
