// Interviews and transcript reading: one call of 109 turns that came as a file, with no times and
// no calendar event, and the reading and scores an assistant gave of it.
import type { Kysely } from 'kysely'
import type { DB } from '#job-db/schema.gen.js'
import type { InterviewItem } from '../../../../src/interviews/interview.schemas.js'
import { importTranscript, mapInterview } from '../../../../src/interviews/interview-store.js'
import { saveReading } from '../../../../src/interviews/read-transcript.js'
import { parseTranscriptText } from '../../../../src/interviews/transcript-text.js'
import { jobIds } from './applications.js'

type State = InterviewItem['parts'][number]['state']
/** One question or requirement, with a part for each state. */
export const interviewItem = (
  id: string,
  type: InterviewItem['type'],
  ...states: State[]
): InterviewItem => ({
  id,
  type,
  text: 'Synthetic ' + id,
  quotes: [{ segmentId: 1, text: 'They said ' + id }],
  parts: states.map((state, i) => ({ text: id + ' part ' + (i + 1), state })),
  answer: states.some((state) => state === 'answered' || state === 'partial')
    ? { summary: 'Said about ' + id, quotes: [{ segmentId: 2, text: 'I said ' + id }] }
    : null,
  speakerInferred: false,
})

const filler = 'and then we looked at the numbers again, changed the plan and told the team. '
const speaker = (i: number) =>
  ['Robin Sample', 'Alex Example', 'Sam Placeholder'][i % 9 ? i % 2 : 2]
/** Short turns and very long ones, as people talk. Turn `i` begins with its own number. */
export const callText = Array.from(
  { length: 109 },
  (_, i) => `${speaker(i)}: Turn ${i}, ${filler.repeat(1 + (i % 7))}`,
).join('\n')

/** The canned answer to the reading task: 12 items, the last one without an answer. */
export const reading = {
  items: Array.from({ length: 12 }, (_, i) => ({
    type: i % 3 ? ('question' as const) : ('requirement' as const),
    text: 'Synthetic point ' + (i + 1),
    quotes: [{ segmentId: i * 8, text: `Turn ${i * 8},` }],
    parts: Array.from({ length: 1 + (i % 4) }, (_, part) => ({
      text: 'Part ' + (part + 1),
      state:
        i === 11 ? ('unanswered' as const) : part ? ('partial' as const) : ('answered' as const),
    })),
    answer:
      i === 11
        ? null
        : {
            summary: 'Synthetic answer ' + (i + 1),
            quotes: [{ segmentId: i * 8 + 1, text: `Turn ${i * 8 + 1},` }],
          },
    speakerInferred: false,
  })),
}

export async function seedInterviews(db: Kysely<DB>) {
  const transcript = parseTranscriptText('Intro call', callText)
  const { id: interviewId } = await importTranscript(db, transcript)
  await mapInterview(db, { interviewId, jobId: jobIds.interview, round: 'Hiring manager' })
  await saveReading(db, { interviewId, revision: transcript.revision }, reading)
}
