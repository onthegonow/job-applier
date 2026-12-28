import { z } from 'zod'
import { pikkuSessionlessFunc } from '#pikku/function'
import { BadRequestError } from '#pikku/error'
import { readJobSearch } from '../../job-applier/onboarding.js'
import { listScoutJobs, reviewArchivedBatch } from '../../job-applier/scout.js'
import { archiveOutOfScope } from '../../job-applier/tracker.js'
import { planTrackerSync } from '../../job-applier/sheets-plan.js'
import { reviewMapSchema, trackerPlanSchema } from '../../job-applier/scout.schemas.js'

export const scoutJobsInput = z.object({})
export const scoutJobsOutput = z.object({
  jobs: z.array(
    z.object({
      id: z.string(),
      company: z.string(),
      title: z.string(),
      url: z.string(),
      score: z.number().nullable(),
      archive: z.string(),
    }),
  ),
})
export const reviewScoutBatchInput = z.object({
  batchId: z.string().regex(/^[a-f0-9]{16,32}$/),
  reviews: reviewMapSchema,
})
export const reviewScoutBatchOutput = z.object({ reviewedIds: z.array(z.string()) })
export const trackerPlanInput = z.object({
  currentIds: z.array(z.string().regex(/^[0-9]+$/)).max(20_000),
  initial: z.boolean().optional(),
  capacity: z.number().int().min(2).max(20_001).optional(),
})

export const listScoutPostings = pikkuSessionlessFunc({
  auth: false,
  readonly: true,
  description: 'Lists local archived opportunities, ordered by ranking.',
  input: scoutJobsInput,
  output: scoutJobsOutput,
  func: async () => ({
    jobs: listScoutJobs().map(({ id, company, title, url, score, versions }) => ({
      id,
      company,
      title,
      url,
      score,
      archive: versions.at(-1)?.path ?? '',
    })),
  }),
})

export const reviewScoutBatch = pikkuSessionlessFunc({
  auth: false,
  description:
    'Saves reviewed qualifications, connection counts and ranking inputs for archived postings. A new job whose review has `track: false` goes to the tracker’s archive, where the person can restore it.',
  input: reviewScoutBatchInput,
  errors: [BadRequestError],
  output: reviewScoutBatchOutput,
  func: async ({ kysely, logger }, { batchId, reviews }, { rpc }) => {
    try {
      const reviewed = await reviewArchivedBatch(
        batchId,
        reviews,
        undefined,
        await readJobSearch(kysely),
      )
      await archiveOutOfScope(
        kysely,
        reviewed.reviewedIds.filter((id) => reviews[id].track === false),
      )
      await rpc
        .startWorkflow('reconcileApplications', {})
        .catch(() => logger.warn('Reviewed jobs queued for recovery.'))
      return reviewed
    } catch (error) {
      throw new BadRequestError(
        error instanceof Error ? error.message : 'Check the capture and review inputs.',
      )
    }
  },
})

export const planScoutTracker = pikkuSessionlessFunc({
  tags: ['outbound'],
  auth: false,
  readonly: true,
  description:
    'Prepares separate Sheets writes and sort requests for verified tracker IDs without sending them.',
  input: trackerPlanInput,
  errors: [BadRequestError],
  output: trackerPlanSchema,
  func: async (_services, { currentIds, initial, capacity }) => {
    try {
      return planTrackerSync(currentIds, initial, capacity)
    } catch (error) {
      throw new BadRequestError(
        error instanceof Error ? error.message : 'Check the tracker configuration.',
      )
    }
  },
})
