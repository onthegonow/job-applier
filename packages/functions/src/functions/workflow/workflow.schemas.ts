import { RequirementCheckpoint } from '../../job-applier/requirement.schemas.js'
import { z } from 'zod'

export const JobId = z.string().regex(/^\d{1,24}$/)
export const RunId = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z0-9_-]+$/)
export const Sha256 = z.string().regex(/^[a-f0-9]{64}$/)

export const StartDiscoveryInput = z.object({
  batchId: z
    .string()
    .min(1)
    .max(128)
    .regex(/^[A-Za-z0-9_-]+$/),
  currentIds: z.array(JobId).min(1).max(5000).optional(),
})
export const StartApplicationInput = z.object({
  jobId: JobId,
  region: z.enum(['US', 'EU']).optional(),
  source: z.enum(['tracker', 'manual']).optional(),
})
export const WorkflowRunInput = z.object({ runId: RunId })
export const WorkflowRunOutput = z.object({ runId: RunId })
export const StartedReview = WorkflowRunOutput.extend({
  /** True when this job's prepared application was there already, with the same documents. */
  existing: z.boolean(),
  /** What the person should know about it. */
  note: z.string().nullable(),
})
export const ReviewDecision = z.object({ approve: z.boolean(), resumeSha256: Sha256 })
export const ReviewInput = WorkflowRunInput.extend(ReviewDecision.shape)
export const ArchiveBatchOutput = z.object({ jobIds: z.array(JobId) })
export const TrackerProposalInput = z.object({ currentIds: z.array(JobId).min(1).max(5000) })
export const TrackerProposalSummary = z.object({
  writes: z.number().int().nonnegative(),
  sorts: z.number().int().nonnegative(),
})
export const ResumeCheckpoint = z.object({
  jobId: JobId,
  resumeSha256: Sha256,
  letterVersion: z.string().optional(),
})
export const DiscoveryResult = ArchiveBatchOutput.extend({ trackerPlanned: z.boolean() })
export const ApplicationResult = ResumeCheckpoint.extend({
  requirements: RequirementCheckpoint.optional(),
  outcome: z.enum(['reviewed', 'declined', 'expired', 'changed']),
})
export const ApplicationStatus = z.object({
  runId: RunId,
  workflow: z.enum(['discoverOpportunities', 'reviewApplication']),
  status: z.string(),
  startedAt: z.string(),
  traceId: z.string().optional(),
  completedAt: z.string().optional(),
  steps: z.array(
    z.object({
      name: z.string(),
      status: z.string(),
      duration: z.number().optional(),
      attempts: z.number().optional(),
    }),
  ),
  output: z.union([DiscoveryResult, ApplicationResult]).optional(),
  error: z.string().optional(),
  waitingForReview: z.boolean(),
  /** Why a prepared application can no longer be approved, and what comes first. */
  outdated: z.string().optional(),
  review: ResumeCheckpoint.optional(),
})
