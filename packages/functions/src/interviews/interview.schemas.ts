import { z } from 'zod'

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

/** `reading`, `failed` and `done` are written by the reader; an import starts at `none`. */
export const ReadingState = z.enum(['none', 'reading', 'failed', 'done'])
export const InterviewSummary = z.object({
  id: z.string(),
  jobId: z.string().nullable(),
  round: z.string(),
  title: z.string(),
  startedAt: z.string().nullable(),
  state: ReadingState,
})
export const InterviewListInput = z.object({})
export const InterviewList = z.object({ interviews: z.array(InterviewSummary) })
export const InterviewDetail = InterviewSummary.extend({
  items: z.array(InterviewItem),
  segments: z.array(Segment),
})
