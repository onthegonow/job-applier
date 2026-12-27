import { z } from 'zod'
import { StartedTextTask } from '../functions/assistant/text-task.schemas.js'

export const Segment = z.object({
  id: z.number().int(),
  speaker: z.string().nullable(),
  /** Seconds from the start of the call. */
  at: z.number().nullable(),
  text: z.string(),
})

export const Transcript = z.object({
  source: z.enum(['file', 'fathom', 'google-meet']),
  externalId: z.string().min(1),
  revision: z.string().min(1),
  title: z.string(),
  startedAt: z.iso.datetime({ offset: true }).nullable(),
  endedAt: z.iso.datetime({ offset: true }).nullable(),
  attendees: z.array(z.string()),
  calendarEventId: z.string().nullable(),
  meetingLink: z.string().nullable(),
  segments: z.array(Segment).min(1).max(5000),
})

export const Quote = z.object({ segmentId: z.number().int(), text: z.string().min(1) })

export const InterviewItem = z.object({
  id: z.string(),
  type: z.enum(['question', 'requirement']),
  /** Short restatement of the question or requirement. */
  text: z.string(),
  /** What they said. */
  quotes: z.array(Quote).min(1),
  parts: z
    .array(
      z.object({
        text: z.string(),
        state: z.enum(['answered', 'partial', 'unanswered', 'not_captured']),
      }),
    )
    .min(1),
  answer: z.object({ summary: z.string(), quotes: z.array(Quote).min(1) }).nullable(),
  speakerInferred: z.boolean(),
})
export type InterviewItem = z.infer<typeof InterviewItem>

const fileName = z.string().min(1).max(200)

export const TranscriptUploadInput = z.object({
  name: fileName,
  contentType: z.enum(['text/plain', 'text/markdown', 'text/vtt', 'application/x-subrip']),
})
export const TranscriptUploadOutput = z.object({
  uploadUrl: z.string(),
  uploadMethod: z.enum(['PUT', 'POST']).optional(),
  uploadHeaders: z.record(z.string(), z.string()).optional(),
  fileKey: z.string(),
})
export const TranscriptFileInput = z.object({ fileKey: z.string().max(200), name: fileName })
export const TranscriptPasteInput = z.object({
  title: z.string().max(200),
  text: z.string().max(2_000_000),
})
export const ImportResult = z.object({ id: z.string(), duplicate: z.boolean() })
export const MapInterviewInput = z.object({
  interviewId: z.string(),
  jobId: z.string().nullable(),
  round: z.string().max(80),
})
export const InterviewIdInput = z.object({ interviewId: z.string() })

/** From 1, the weakest, to 4. What each one means is in `rubric` in `scoring.ts`. */
const Score = z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)])
export const ItemScore = z.object({
  itemId: z.string(),
  score: Score,
  /** Why it has this score. */
  reason: z.string(),
  /** What a strong answer would have included. */
  missing: z.string(),
  /** A stronger answer, with the words of the résumé or notes it is built on. */
  example: z.object({ text: z.string(), quotes: z.array(z.string()).min(1) }).nullable(),
  /** What to get ready, above all when the résumé and notes back no example. */
  prepare: z.string(),
})
/** What the scoring saves. The rest of the next round is worked out from the scores. */
export const SavedScores = z.object({
  scores: z.array(ItemScore),
  followUps: z.array(z.object({ itemId: z.string(), question: z.string() })),
  prepare: z.array(z.object({ itemId: z.string(), text: z.string() })),
})
/** `nothing` means that no item can be scored. Older scores stay while new ones are made. */
export const ScoringState = z.enum(['nothing', 'none', 'scoring', 'failed', 'done'])
export const InterviewReview = z.object({
  state: ScoringState,
  scores: z.array(ItemScore),
  /** Items that should have a score, but the saved answer gave none. */
  unscored: z.number(),
  nextRound: SavedScores.omit({ scores: true })
    .extend({
      /** Questions with a weak answer or none, weakest first. */
      rework: z.array(z.string()),
      /** Requirements the answers hardly touched or missed, weakest first. */
      uncovered: z.array(z.string()),
    })
    .nullable(),
})

/** `done` is saved with the items. The others come from the run that reads the transcript. */
export const ReadingState = z.enum(['none', 'reading', 'failed', 'done', 'too_long'])
export const InterviewSummary = z.object({
  id: z.string(),
  jobId: z.string().nullable(),
  round: z.string(),
  title: z.string(),
  startedAt: z.string().nullable(),
})
export const InterviewListInput = z.object({})
export const InterviewList = z.object({ interviews: z.array(InterviewSummary) })
export const InterviewDetail = InterviewSummary.extend({
  state: ReadingState,
  /** Items dropped because their quotes are not in the transcript. */
  leftOut: z.number(),
  items: z.array(InterviewItem),
  review: InterviewReview,
  segments: z.array(Segment),
})

export const InterviewScores = InterviewDetail.omit({ segments: true, leftOut: true })

export const ReadingInput = InterviewIdInput.extend({ revision: z.string() })
export const StartReadingInput = ReadingInput.extend({ provider: z.string() })
export const SaveReadingInput = ReadingInput.extend({ task: StartedTextTask })
export const ReadingResult = z.object({ saved: z.number(), leftOut: z.number() })
export const ScoringResult = z.object({ scored: z.number(), unscored: z.number() })
