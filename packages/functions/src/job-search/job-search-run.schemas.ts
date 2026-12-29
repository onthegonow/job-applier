import { z } from 'zod'
import { JobId } from '../schemas/applications/application-cli.schemas.js'
import { StartedTextTask } from '../schemas/assistant/text-task.schemas.js'

export const searchLimits = { places: 10, jobs: 10, mostJobs: 25 }
const place = z.string().trim().min(1).max(200)
const Workplace = z.enum(['onsite', 'hybrid', 'remote'])
const Job = z.object({ title: z.string(), company: z.string() })

export const StartJobSearchInput = z.object({
  places: z
    .array(place)
    .min(1)
    .max(searchLimits.places)
    .optional()
    .describe(
      'Only these places, such as "Berlin, Germany". Give the country too: many towns share a name. Leave it out for every saved place.',
    ),
  limit: z
    .number()
    .int()
    .min(1)
    .max(searchLimits.mostJobs)
    .optional()
    .describe('The most new jobs to add for each place. 10 when left out.'),
})
export const ReadJobSearchRunInput = z.object({})

/** What stops the whole search until the person acts. */
export const SearchStop = z.enum(['sign_in', 'limit', 'browser'])
export type SearchStop = z.infer<typeof SearchStop>

export const PlaceSearch = z.object({
  place: z.string(),
  /** The full name of the place that LinkedIn searched. Null until it is known. */
  name: z.string().nullable(),
  state: z.enum(['waiting', 'searching', 'done', 'needs_person', 'failed']),
  /** Why it needs the person or failed, and what to do, in plain words. */
  problem: z.string().nullable(),
  /** How many different jobs were in the results that were read. */
  found: z.number().int(),
  alreadyTracked: z.number().int(),
  skipped: z.array(Job.extend({ place: z.string(), reason: z.string() })),
  added: z.array(
    Job.extend({
      jobId: JobId,
      location: z.string(),
      /** Null when neither the results nor the listing say it. */
      workplace: Workplace.nullable(),
    }),
  ),
})
export const JobSearchRun = z.object({
  runId: z.string(),
  state: z.enum(['running', 'done', 'needs_person', 'failed']),
  /** It waits for other work in the one LinkedIn browser, or for Pause to end. */
  waiting: z.boolean(),
  startedAt: z.number(),
  endedAt: z.number().nullable(),
  /** The place that is searched now. */
  current: z.string().nullable(),
  added: z.number().int(),
  /** Set when a sign-in, a limit or the browser stopped it. What was added stays. */
  stop: SearchStop.nullable(),
  /** The outcome so far in one sentence. */
  summary: z.string(),
  places: z.array(PlaceSearch),
})
export type JobSearchRun = z.infer<typeof JobSearchRun>
/** Null when no search ever ran. */
export const JobSearchRunView = z.object({ run: JobSearchRun.nullable() })
export const JobSearchStarted = z.object({
  /** False when a search was running already. That one is returned. */
  started: z.boolean(),
  run: JobSearchRun,
})

// The workflow and its steps.

export const SearchForJobsInput = z.object({
  places: z.array(place),
  limit: z.number().int(),
  /** The run that was cut off and that this one goes on from. */
  after: z.string().optional(),
})
export const SearchForJobsResult = z.object({
  outcome: z.enum(['done', 'needs_person']),
  stop: SearchStop.nullable(),
})
export const SearchPlanInput = z.object({ runId: z.string(), places: z.array(place) })
export const SearchPlan = z.object({
  places: z.array(
    z.object({
      place,
      /** What a run that was cut off already did here. */
      opened: z.array(JobId),
      added: z.array(JobId),
      /** One for each kind of role, with a name for the step. */
      searches: z.array(z.object({ id: z.string(), words: z.string() })),
    }),
  ),
})
/** Given once an assistant answered. The step then takes that answer and opens no page itself. */
const task = StartedTextTask.optional()
/** Job Applier's own browser cannot do it now, so the step after this asks an assistant. */
const elsewhere = z.boolean().optional()
export const FindPlaceInput = z.object({ runId: z.string(), place, task })
export const FoundPlace = z.object({
  name: z.string().nullable(),
  geoId: z.string().nullable(),
  problem: z.string().nullable(),
  stop: SearchStop.nullable(),
  elsewhere,
})
export const SearchPlaceInput = z.object({
  runId: z.string(),
  place,
  name: z.string(),
  geoId: z.string(),
  words: z.string(),
  limit: z.number().int(),
  /** The jobs of this place that were opened before, and those of them that were added. */
  opened: z.array(JobId),
  added: z.array(JobId),
  task,
})
export const OpenJob = Job.extend({
  jobId: JobId,
  place: z.string(),
  workplace: Workplace.nullable(),
})
export const SeenJob = Job.extend({
  place: z.string(),
  tracked: z.boolean(),
  /** Why it was left out. Null for one that is tracked or will be opened. */
  reason: z.string().nullable(),
})
export const SearchedPlace = z.object({
  seen: z.array(SeenJob),
  open: z.array(OpenJob),
  problem: z.string().nullable(),
  stop: SearchStop.nullable(),
  elsewhere,
})
export const OpenJobInput = z.object({
  runId: z.string(),
  place,
  name: z.string(),
  job: OpenJob,
  task,
})
const FoundJob = PlaceSearch.shape.added.element.extend({ batchId: z.string() })
export const OpenedJob = z.object({
  /** Set when it fits: what to add, and the capture that holds its posting. */
  found: FoundJob.nullable(),
  tracked: z.boolean(),
  reason: z.string().nullable(),
  stop: SearchStop.nullable(),
  elsewhere,
})
export const SaveJobInput = z.object({ place, job: OpenJob, found: FoundJob })
/** What to ask in the browser that can do it. */
export const AskSearchInput = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('place'), runId: z.string(), place }),
  z.object({
    kind: z.literal('results'),
    runId: z.string(),
    place,
    words: z.string(),
    geoId: z.string(),
  }),
  z.object({ kind: z.literal('job'), runId: z.string(), place, job: OpenJob }),
])
export const SavedJob = z.object({
  added: PlaceSearch.shape.added.element.nullable(),
  tracked: z.boolean(),
  reason: z.string().nullable(),
  stop: SearchStop.nullable(),
})
export const SettleSearchInput = z.object({ runId: z.string(), stop: SearchStop.nullable() })
export const SearchSettled = z.object({ added: z.number().int() })
