import { z } from 'zod'

const name = z.string().trim().min(1).max(100)
export const ResumeBranch = z.object({
  role: z.string(),
  industry: z.string(),
  /** Null while it is only suggested. */
  resume: z.object({ id: z.string(), displayName: z.string() }).nullable(),
})
export const ReadResumeBranchesInput = z.object({})
export const CreateResumeBranchInput = z.object({
  role: name.describe('The name of one of their top roles, as readResumeBranches gives it.'),
  industry: name.describe('The name of one of their top industries, as it gives it.'),
})
export const ResumeBranches = z.object({
  mains: z.array(z.object({ id: z.string(), displayName: z.string() })),
  /** Top roles × top industries, by combined priority. */
  branches: z.array(ResumeBranch),
  /** What the person has not chosen yet, without which no branch can be suggested. */
  missing: z.enum(['roles', 'industries']).nullable(),
})
