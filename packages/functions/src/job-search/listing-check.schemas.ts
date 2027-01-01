import { z } from 'zod'
import { JobId } from '../schemas/applications/application-cli.schemas.js'
import { SearchStop } from './job-search-run.schemas.js'

/** What a job's own page says about applying. */
export const ListingResult = z.enum(['open', 'closed', 'gone', 'unknown'])

/** A posting that no longer takes applications, as the tracker shows it. */
export const ListingGone = z.object({
  /** The few words of the page that say so, or that it shows in place of the posting. */
  evidence: z.string(),
  checkedAt: z.number().int(),
})

export const CheckListingsInput = z.object({
  /** Only this job, because work on it begins. Otherwise those that are due. */
  jobId: JobId.optional(),
})
export const ListingsChecked = z.object({
  checked: z.number().int(),
  /** What ended the day's checks early. */
  stop: SearchStop.nullable(),
})
export const ChooseListingsInput = CheckListingsInput
export const CheckBeforeWorkInput = z.object({ jobId: JobId })
export const CheckBeforeWork = z.object({ started: z.boolean() })
export const ChosenListings = z.object({ jobs: z.array(JobId) })
export const CheckListingInput = z.object({
  runId: z.string(),
  jobId: JobId,
  /** The one second look of the day, at a page that did not show the posting. */
  again: z.boolean().optional(),
  /** Work on it begins, so its age does not matter. */
  asked: z.boolean().optional(),
})
export const ListingChecked = z.object({
  /** Null when the job no longer waits for a check, or nothing could be read. */
  result: ListingResult.nullable(),
  stop: SearchStop.nullable(),
})
export const ConfirmGoneInput = z.object({
  /** LinkedIn was just seen to work. */
  works: z.boolean(),
})
export const GoneConfirmed = z.object({
  gone: z.number().int(),
  /** The posting to look at once more, while nothing shows that LinkedIn works. */
  again: JobId.nullable(),
})
export const SeeJobsPageInput = z.object({ runId: z.string() })
export const JobsPageSeen = z.object({ works: z.boolean(), stop: SearchStop.nullable() })
export const SettleChecksInput = z.object({ runId: z.string() })
export const ChecksSettled = z.object({ closed: z.boolean() })
