import type { Kysely } from 'kysely'
import type { DB } from '#job-db/schema.gen.js'
import { statusFromMail } from '../job-applier/application-status.js'

/**
 * The only place an interview changes an application's status.
 *
 * "offer" is the email kind that may move an application from every status before
 * a finished interview, so it answers whether this one may still move forward.
 */
export async function markInterviewComplete(
  db: Kysely<DB>,
  jobId: string,
  at: number,
  /** False when the transcript says nothing about when the call was. */
  timed: boolean,
) {
  const row = await db
    .selectFrom('jobApplierApplications')
    .select(['dataJson', 'version'])
    .where('jobId', '=', jobId)
    .executeTakeFirstOrThrow()
  const state = JSON.parse(row.dataJson) as { status: string; statusSetAt?: number }
  if (state.status === 'Interview Complete' || !statusFromMail(state, { kind: 'offer', at })) return
  // An undated transcript may be an earlier round, so it cannot close a scheduled one.
  if (!timed && state.status === 'Interview Scheduled') return
  await db
    .updateTable('jobApplierApplications')
    .set({
      version: row.version + 1,
      dataJson: JSON.stringify({
        ...state,
        status: 'Interview Complete',
        statusSetAt: at,
        // Mail is replayed over the baseline, so without this a later email would undo it.
        baseline: { status: 'Interview Complete', at },
      }),
    })
    .where('jobId', '=', jobId)
    .execute()
}
