import { z } from 'zod'
import { NotFoundError } from '#pikku/error'
import type { SingletonServices } from '#pikku/function'
import { JobId } from '../functions/applications/application-cli.schemas.js'
import { InterviewItem, Quote } from './interview.schemas.js'

export const PrepInput = z.object({ jobId: JobId })
/** Where an item came from: the interview and the name the person gave its round. */
const From = z.object({ id: z.string(), interviewId: z.string(), round: z.string() })
const Asked = From.extend({ text: z.string(), quotes: z.array(Quote) })
export const PrepSheet = z.object({
  jobId: JobId,
  company: z.string(),
  role: z.string(),
  status: z.string(),
  /** The interviews attached to this opportunity, oldest first. */
  rounds: z.array(
    z.object({
      interviewId: z.string(),
      round: z.string(),
      title: z.string(),
      startedAt: z.string().nullable(),
      /** False while its questions and requirements have not been read. Its counts are then 0. */
      read: z.boolean(),
      questions: z.number().int(),
      requirements: z.number().int(),
    }),
  ),
  /** False when no round has a finished reading: the three lists are then empty. */
  hasReading: z.boolean(),
  /** Questions not fully answered: unanswered first, then partly, then not in the transcript. */
  practise: z.array(
    Asked.extend({
      state: z.enum(['unanswered', 'partial', 'not_captured']),
      /** What was said in answer, or null when nothing was. */
      answer: z.string().nullable(),
      /** The parts of the question that were not fully answered. */
      missed: z.array(z.string()),
    }),
  ),
  /** What the company said it needs: not yet addressed first, then partly, then addressed. */
  needs: z.array(
    Asked.extend({
      state: z.enum(['unanswered', 'partial', 'answered']),
      answer: z.string().nullable(),
    }),
  ),
  /** Fully answered questions, with the answer to use again. */
  asked: z.array(Asked.extend({ answer: z.string() })),
})
type Sheet = z.infer<typeof PrepSheet>
type Lists = Pick<Sheet, 'practise' | 'needs' | 'asked'>

/** One interview with the items of its finished reading, or null when it has none. */
export type Reading = Omit<Sheet['rounds'][number], 'read' | 'questions' | 'requirements'> & {
  items: InterviewItem[] | null
}

const order = ['unanswered', 'partial', 'not_captured', 'answered'] as const
const byState = <T extends { state: (typeof order)[number] }>(rows: T[]) =>
  // The sort is stable, so rounds stay oldest first and items stay as they came up.
  [...rows].sort((a, b) => order.indexOf(a.state) - order.indexOf(b.state))

/** The rounds and the three lists, from interviews given oldest first. Nothing is dropped. */
export function prepLists(readings: Reading[]): Lists & Pick<Sheet, 'rounds' | 'hasReading'> {
  const lists: Lists = { practise: [], needs: [], asked: [] }
  for (const { interviewId, round, items } of readings) {
    for (const { id, type, text, quotes, parts, answer } of items ?? []) {
      const states = parts.map((part) => part.state)
      const all = (state: (typeof states)[number]) => states.every((each) => each === state)
      const row = { id, interviewId, round, text, quotes }
      const said = answer?.summary ?? null
      if (type === 'requirement') {
        // A requirement the transcript shows no answer to is one still to address.
        const open = states.every((each) => each === 'unanswered' || each === 'not_captured')
        const state = all('answered') ? 'answered' : open ? 'unanswered' : 'partial'
        lists.needs.push({ ...row, state, answer: said })
      } else if (all('answered') && said !== null) lists.asked.push({ ...row, answer: said })
      else {
        const missed = parts.filter((part) => part.state !== 'answered')
        const state = all('unanswered')
          ? 'unanswered'
          : states.some((each) => each === 'unanswered' || each === 'partial')
            ? 'partial'
            : 'not_captured'
        lists.practise.push({ ...row, state, answer: said, missed: missed.map((p) => p.text) })
      }
    }
  }
  return {
    rounds: readings.map(({ items, ...round }) => ({
      ...round,
      read: !!items,
      questions: items?.filter((item) => item.type === 'question').length ?? 0,
      requirements: items?.filter((item) => item.type === 'requirement').length ?? 0,
    })),
    hasReading: readings.some(({ items }) => items),
    practise: byState(lists.practise),
    needs: byState(lists.needs),
    asked: lists.asked,
  }
}

/** The opportunities with at least one finished reading. */
export async function jobsWithReading(db: SingletonServices['kysely']) {
  const rows = await db
    .selectFrom('jobApplierInterviews')
    .select('jobId')
    .distinct()
    .where('jobId', 'is not', null)
    .where('extractionState', '=', 'done')
    .execute()
  return rows.flatMap(({ jobId }) => (jobId ? [jobId] : []))
}

/** What to read before the next round of one opportunity, from its saved readings. Read-only. */
export async function readPrep(
  { kysely }: Pick<SingletonServices, 'kysely'>,
  jobId: string,
): Promise<Sheet> {
  const job = await kysely
    .selectFrom('jobApplierJobs as j')
    .innerJoin('jobApplierCompanies as c', 'j.companyId', 'c.companyId')
    .innerJoin('jobApplierApplications as a', 'a.jobId', 'j.jobId')
    .select(['c.name as company', 'j.title as role', 'a.dataJson'])
    .where('j.jobId', '=', jobId)
    .executeTakeFirstOrThrow(() => new NotFoundError('Opportunity not found.'))
  const rows = await kysely
    .selectFrom('jobApplierInterviews')
    .select(['id as interviewId', 'round', 'title', 'startedAt', 'extractionState', 'createdAt'])
    .where('jobId', '=', jobId)
    .orderBy('createdAt')
    .orderBy('id')
    .execute()
  // An undated transcript takes the place of the time it was added.
  const at = (row: (typeof rows)[number]) =>
    row.startedAt ? Date.parse(row.startedAt) : row.createdAt
  const interviews = [...rows].sort((a, b) => at(a) - at(b))
  const read = interviews.filter((each) => each.extractionState === 'done')
  const saved = read.length
    ? await kysely
        .selectFrom('jobApplierInterviewItems')
        .select(['interviewId', 'dataJson'])
        .where(
          'interviewId',
          'in',
          read.map((each) => each.interviewId),
        )
        .orderBy('position')
        .execute()
    : []
  const { status } = JSON.parse(job.dataJson) as { status?: string }
  return {
    jobId,
    company: job.company,
    role: job.role,
    status: status || 'New',
    ...prepLists(
      interviews.map(({ interviewId, round, title, startedAt, extractionState }) => ({
        interviewId,
        round,
        title,
        startedAt,
        items:
          extractionState === 'done'
            ? saved
                .filter((row) => row.interviewId === interviewId)
                .map((row) => InterviewItem.parse(JSON.parse(row.dataJson)))
            : null,
      })),
    ),
  }
}
