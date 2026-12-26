import type { Kysely } from 'kysely'
import type { z } from 'zod'
import type { DB } from '#job-db/schema.gen.js'
import { NotFoundError } from '#pikku/error'
import type { SingletonServices } from '#pikku/function'
import { hasEnded, nextRun } from '../lib/start-once.js'
import { InterviewItem } from './interview.schemas.js'
import type { InterviewDetail, ReadingState } from './interview.schemas.js'
import { transcriptOf, tooLong } from './read-transcript.js'

type Services = Pick<SingletonServices, 'kysely' | 'workflowService'>

/** Each transcript revision is read once. A failed reading can be asked for again. */
export const readingWork = (interviewId: string, revision: string) => ({
  workflow: 'readInterviewTranscript',
  key: JSON.stringify([interviewId, revision]),
})

/** The run that last read this revision, if there is one. */
export async function readingRun(services: Services, interviewId: string, revision: string) {
  if (!services.workflowService) return
  const work = { ...readingWork(interviewId, revision), again: 'never' as const }
  return services.workflowService.getRun((await nextRun(services, work)).runId)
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
  const items = await kysely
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
    const run = await readingRun(services, interviewId, revision)
    state = tooLong(segments)
      ? 'too_long'
      : !run
        ? 'none'
        : hasEnded(run.status)
          ? 'failed'
          : 'reading'
  }
  return {
    ...row,
    state,
    items: items.map((item) => InterviewItem.parse(JSON.parse(item.dataJson))),
    segments,
  }
}
