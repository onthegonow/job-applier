import type { Kysely } from 'kysely'
import type { z } from 'zod'
import type { DB } from '#job-db/schema.gen.js'
import { NotFoundError } from '#pikku/error'
import type { SingletonServices } from '#pikku/function'
import { goesOnByItself } from '../lib/lost-runs.js'
import { hasEnded, nextRun } from '../lib/start-once.js'
import { InterviewItem } from './interview.schemas.js'
import type { InterviewDetail, InterviewReview, ReadingState } from './interview.schemas.js'
import { transcriptOf, tooLong } from './read-transcript.js'
import { nextRound, savedScores, scorable } from './scoring.js'

type Services = Pick<SingletonServices, 'kysely' | 'workflowService'>

/** Each transcript revision is read once. A failed reading can be asked for again. */
export const readingWork = (interviewId: string, revision: string) => ({
  workflow: 'readInterviewTranscript',
  key: JSON.stringify([interviewId, revision]),
})

/** Scored once after the reading, and again whenever the person asks. */
export const scoringWork = (interviewId: string, revision: string) => ({
  workflow: 'scoreInterviewAnswers',
  key: JSON.stringify([interviewId, revision]),
})

/** The last run of this work, if there is one. */
export async function lastRun(services: Services, work: ReturnType<typeof readingWork>) {
  if (!services.workflowService) return
  const { runId } = await nextRun(services, { ...work, again: 'never' })
  return services.workflowService.getRun(runId)
}

/** Whether the run is over and no other goes on with its work. */
const isOver = async (
  { kysely }: Services,
  run: NonNullable<Awaited<ReturnType<typeof lastRun>>>,
) => hasEnded(run.status) && !(await goesOnByItself(kysely, run))

/** The saved scores, and where the scoring is. The reading's run starts the first scoring. */
async function reviewOf(
  services: Services,
  { interviewId, revision }: { interviewId: string; revision: string },
  items: InterviewItem[],
): Promise<z.infer<typeof InterviewReview>> {
  const count = items.filter(scorable).length
  if (!count) return { state: 'nothing', scores: [], unscored: 0, nextRound: null }
  const [saved, run] = await Promise.all([
    savedScores(services.kysely, interviewId, revision),
    lastRun(services, scoringWork(interviewId, revision)),
  ])
  const working = async () => {
    const reading = await lastRun(services, readingWork(interviewId, revision))
    return !!reading && !(await isOver(services, reading))
  }
  const state =
    saved && (!run || run.id === saved.runId)
      ? 'done'
      : run
        ? (await isOver(services, run))
          ? 'failed'
          : 'scoring'
        : (await working())
          ? 'scoring'
          : 'none'
  return {
    state,
    scores: saved?.scores ?? [],
    unscored: saved ? count - saved.scores.length : 0,
    nextRound: saved ? nextRound(items, saved) : null,
  }
}

const summaries = (db: Kysely<DB>) =>
  db.selectFrom('jobApplierInterviews').select(['id', 'jobId', 'round', 'title', 'startedAt'])

export async function listInterviews(db: Kysely<DB>) {
  return {
    interviews: await summaries(db).orderBy('createdAt', 'desc').orderBy('id').execute(),
  }
}

/** One interview with its items in the order they came up, and the transcript they quote. */
export async function readInterview(
  services: Services,
  interviewId: string,
): Promise<z.infer<typeof InterviewDetail>> {
  const { kysely } = services
  const { extractionState, ...row } = await summaries(kysely)
    .select(['extractionState', 'leftOut'])
    .where('id', '=', interviewId)
    .executeTakeFirstOrThrow(() => new NotFoundError('Interview not found.'))
  const rows = await kysely
    .selectFrom('jobApplierInterviewItems')
    .select('dataJson')
    .where('interviewId', '=', interviewId)
    .orderBy('position')
    .execute()
  const { revision, transcript } = await transcriptOf(kysely, interviewId)
  const { segments } = transcript
  // Only a saved reading is on the row. The run knows the rest, so a crash leaves nothing stale.
  let state: z.infer<typeof ReadingState> = 'done'
  if (extractionState !== 'done') {
    const run = await lastRun(services, readingWork(interviewId, revision))
    state = tooLong(segments)
      ? 'too_long'
      : !run
        ? 'none'
        : (await isOver(services, run))
          ? 'failed'
          : 'reading'
  }
  const items = rows.map((item) => InterviewItem.parse(JSON.parse(item.dataJson)))
  return {
    ...row,
    state,
    items,
    review: await reviewOf(services, { interviewId, revision }, items),
    segments,
  }
}
