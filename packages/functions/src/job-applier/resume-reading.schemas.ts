import { z } from 'zod'

// The editor takes at most this much in one field.
const line = z.string().max(4000)
const lines = z.array(line).max(80)

export const ResumeEntry = z
  .object({
    title: line,
    organization: line.describe('The employer or school of this one entry.'),
    place: line,
    dates: line.describe('The dates of this one entry.'),
    text: lines,
    bullets: lines.describe('One item for each bullet. Never another job.'),
  })
  .describe('One job, study or project. Two jobs are always two entries.')
/** A résumé of any profession. An empty string means the person's file does not say. */
export const ResumeDocument = z.object({
  name: line.regex(/\S/),
  headline: line,
  contacts: z
    .array(z.object({ kind: z.enum(['email', 'phone', 'link', 'other']), text: line }))
    .max(20),
  summary: lines,
  sections: z
    .array(
      z.object({
        heading: line,
        text: lines,
        bullets: lines,
        entries: z.array(ResumeEntry).max(60),
      }),
    )
    .max(30),
})
export type ResumeDocument = z.infer<typeof ResumeDocument>

/** What is kept of a reading, with what the person should look at. */
export const SavedReading = z.object({
  resume: ResumeDocument,
  /** In the reading, but not word for word in the file. */
  unmatched: z.array(z.string()),
  /** Lines of the file with a word that is nowhere in the reading. */
  leftOut: z.array(z.string()),
})

export const ReadingState = z.enum([
  /** No résumé is saved, or this copy has its own templates. */
  'none',
  /** Saved, but not read yet. */
  'unread',
  'reading',
  /** Read, and waiting for the person's yes. */
  'review',
  /** Approved. It is the main résumé in the editor. */
  'ready',
  /** The file has no text in it, as in a scan. */
  'no_text',
  'failed',
])
export const MainResumeReading = z.object({
  state: ReadingState,
  /** Name it in the yes, so that only what the person saw is approved. */
  revision: z.number().int(),
  /** Why a failed reading stopped. */
  problem: z.string().nullable(),
  /** The reading, while it waits for the person. */
  review: SavedReading.nullable(),
})

export const ReadingRevision = z.object({ revision: z.number().int() })
export const ReadAgainInput = z.object({
  note: z
    .string()
    .max(2000)
    .optional()
    .describe('What the person says is wrong with the last reading, in their words.'),
})
export const StartResumeReadingInput = ReadingRevision.extend({ provider: z.string() })
export const SaveResumeReadingInput = ReadingRevision.extend({
  task: z.object({ taskId: z.string(), provider: z.string() }),
})
export const ResumeOpened = z.object({ readable: z.boolean() })
export const ResumeReadingSaved = z.object({ review: z.boolean() })
export const ResumeReadingResult = z.object({
  outcome: z.enum(['used', 'declined', 'no_text', 'replaced']),
})
/** The answer at the gate. */
export const ResumeDecision = z.object({ approve: z.boolean() })
/** The gate's name. The workflow repeats it as a literal, and a test keeps the two equal. */
export const resumeApproval = 'Review the main résumé'

export const PaperSize = z.enum(['letter', 'a4', 'both'])
export const ResumePreferences = z.object({
  /** The paper sizes that résumés are made in. Null until chosen, which makes both. */
  paper: PaperSize.nullable(),
  /** The most pages the person wants. Null when they stated none. Nothing enforces it. */
  maxPages: z.number().int().nullable(),
})
export const ResumePreferencesInput = z
  .object({
    paper: PaperSize.optional(),
    maxPages: z
      .number()
      .int()
      .min(1)
      .max(10)
      .nullable()
      .optional()
      .describe('Only a length the person stated themselves. Null takes it back.'),
  })
  .describe('What is left out stays as it is.')
