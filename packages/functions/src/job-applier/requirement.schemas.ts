import { z } from 'zod'
import { ErrorCode } from '../providers/contract.js'
import { StartedTextTask } from '../schemas/assistant/text-task.schemas.js'

export const RequirementImportance = z.enum(['required', 'preferred', 'unspecified'])
export const RequirementKind = z.enum(['qualification', 'responsibility', 'logistics'])
/** P1 decides who is hired, P2 is weighed too, and P3 rarely changes the outcome. */
export const RequirementPriority = z.enum(['P1', 'P2', 'P3'])
export const RequirementQuote = z.object({
  id: z.string(),
  text: z.string(),
  quote: z.string(),
  importance: RequirementImportance,
  kind: RequirementKind,
  rank: z.number().int().positive().optional(),
  /** Only missing in what was kept before requirements had one. */
  priority: RequirementPriority.optional(),
})

export const JobRequirements = z.object({
  jobId: z.string(),
  sourceHash: z.string(),
  status: z.enum(['not-analyzed', 'ready', 'stale']),
  requirements: z.array(RequirementQuote),
  /** False when the priorities only follow the order, because nobody has set them yet. */
  prioritized: z.boolean(),
})

export const AnalyzeJobInput = z.object({ jobId: z.string().regex(/^\d{1,24}$/) })
export const ReviewJobRequirementInput = AnalyzeJobInput.extend({
  source: z.enum(['tracker', 'manual']).optional(),
})
export const RequirementCheckpoint = z.object({
  /**
   * `working` is being read now, and `failed` could not be started. `needs-configuration` is only in
   * applications that were prepared before the app asked the assistant itself.
   */
  status: z.enum(['ready', 'working', 'failed', 'needs-configuration']),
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
        priority: RequirementPriority,
        kind: RequirementKind,
        existingId: z.string().nullable().optional(),
      }),
    )
    .max(100),
})

/** One version of a job's posting. All that the run which reads it keeps. */
export const PostingVersion = AnalyzeJobInput.extend({ sourceHash: z.string() })
export const ExtractionRequest = PostingVersion.extend({ extraction: Extraction })
export const StartExtractionTaskInput = PostingVersion.extend({
  provider: z.string(),
  /** After an answer that was refused. */
  again: z.boolean(),
})
export const SaveExtractionInput = PostingVersion.extend({
  task: StartedTextTask,
  /** The second answer. One without requirements then means that the posting has none. */
  last: z.boolean().optional(),
})
export const ExtractionSaved = z.object({
  count: z.number().int(),
  /** Why the answer was refused, for a person to read, or null when it is saved. */
  refused: z.string().nullable(),
})
export const StartExtractionInput = AnalyzeJobInput.extend({
  /** Also when it was read before, but no requirements were found or they have no priorities yet. */
  again: z.boolean().optional(),
})
export const ExtractionState = z.enum(['none', 'working', 'done', 'failed'])
export const ExtractionView = z.object({
  jobId: z.string(),
  /** Which version of the posting this is about. */
  sourceHash: z.string(),
  /** `none` was never asked for this version of the posting. `working` waits for the assistant. */
  state: ExtractionState,
  /** How many requirements are saved. `done` with 0 means that the posting has none. */
  count: z.number().int(),
  /** False when the saved requirements have no priorities of their own yet. */
  prioritized: z.boolean(),
  /** What happens now, while it is `working`. */
  step: z.enum(['asking', 'reading', 'checking', 'limited']).nullable(),
  /** Why it failed, for a person to read. With `done`, why the priorities were not set. */
  problem: z.string().nullable(),
  /** The assistant's own reason, when it is why this failed. */
  code: ErrorCode.nullable(),
  assistant: z.string().nullable(),
  /** When its usage limit ends. */
  resumeAt: z.number().nullable(),
  runId: z.string().nullable(),
})
export const ExtractionStarted = z.object({
  /** False when it is already read or being read. */
  started: z.boolean(),
  extraction: ExtractionView,
})
/** False when it was checked before, or has no résumé to check. */
export const ResumeCheckStarted = z.object({ started: z.boolean() })
export const RankingExample = z.object({
  title: z.string(),
  orderedRequirements: z.array(z.string()),
})

export const RankRequirements = AnalyzeJobInput.extend({
  sourceHash: z.string(),
  previous: z.array(z.string()).max(500),
  order: z.array(z.string()).min(1).max(500),
  /** The one that the person puts in another group. The order holds within each group. */
  moved: z.object({ id: z.string(), priority: RequirementPriority }).optional(),
})
