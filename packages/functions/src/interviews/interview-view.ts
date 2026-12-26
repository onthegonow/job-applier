import { sql, type Kysely } from 'kysely'
import type { z } from 'zod'
import type { DB } from '#job-db/schema.gen.js'
import { NotFoundError } from '#pikku/error'
import { InterviewItem, ReadingState, Transcript } from './interview.schemas.js'
import type { InterviewDetail, InterviewSummary } from './interview.schemas.js'

const summaries = (db: Kysely<DB>) =>
  db
    .selectFrom('jobApplierInterviews')
    .select(['id', 'jobId', 'round', 'title', 'startedAt', 'extractionState'])
type Row = Awaited<ReturnType<ReturnType<typeof summaries>['execute']>>[number]
const summary = ({ extractionState, ...row }: Row): z.infer<typeof InterviewSummary> => ({
  ...row,
  state: ReadingState.parse(extractionState),
})

export async function listInterviews(db: Kysely<DB>) {
  const rows = await summaries(db).orderBy('createdAt', 'desc').orderBy('id').execute()
  return { interviews: rows.map(summary) }
}

/** One interview with its items in the order they came up, and the transcript they quote. */
export async function readInterview(
  db: Kysely<DB>,
  interviewId: string,
): Promise<z.infer<typeof InterviewDetail>> {
  const row = await summaries(db)
    .where('id', '=', interviewId)
    .executeTakeFirstOrThrow(() => new NotFoundError('Interview not found.'))
  const items = await db
    .selectFrom('jobApplierInterviewItems')
    .select('dataJson')
    .where('interviewId', '=', interviewId)
    .orderBy('position')
    .execute()
  // A later revision is a later row.
  const transcript = await db
    .selectFrom('jobApplierTranscripts')
    .select('dataJson')
    .where('interviewId', '=', interviewId)
    .orderBy(sql`rowid`, 'desc')
    .executeTakeFirstOrThrow()
  return {
    ...summary(row),
    items: items.map((item) => InterviewItem.parse(JSON.parse(item.dataJson))),
    segments: Transcript.parse(JSON.parse(transcript.dataJson)).segments,
  }
}
