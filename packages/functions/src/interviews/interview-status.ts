import type { Kysely } from 'kysely'
import type { DB } from '#job-db/schema.gen.js'
import type { z } from 'zod'
import { statusFromMail } from '../job-applier/application-status.js'
import type { JobState } from '../job-applier/tracker.schemas.js'

type State = z.infer<typeof JobState>
const complete = 'Interview Complete'

/**
 * With `restoreStatus`, the only place an interview changes an application's status.
 *
 * "offer" is the email kind that may move an application from every status before
 * a finished interview, so it answers whether this one may still move forward.
 */
export async function markInterviewComplete(
  db: Kysely<DB>,
  { jobId, interviewId }: { jobId: string; interviewId: string },
  at: number,
  /** False when the transcript says nothing about when the call was. */
  timed: boolean,
) {
  const row = await db
    .selectFrom('jobApplierApplications')
    .select(['dataJson', 'version'])
    .where('jobId', '=', jobId)
    .executeTakeFirstOrThrow()
  const state = JSON.parse(row.dataJson) as State
  if (state.status === complete || !statusFromMail(state, { kind: 'offer', at })) return
  // An undated transcript may be an earlier round, so it cannot close a scheduled one.
  if (!timed && state.status === 'Interview Scheduled') return
  await db
    .updateTable('jobApplierApplications')
    .set({
      version: row.version + 1,
      dataJson: JSON.stringify({
        ...state,
        status: complete,
        statusSetAt: at,
        beforeInterview: {
          interviewId,
          at,
          status: state.status,
          statusSetAt: state.statusSetAt,
          baseline: state.baseline,
        },
        // Mail is replayed over the baseline, so without this a later email would undo it.
        baseline: { status: complete, at },
      }),
    })
    .where('jobId', '=', jobId)
    .execute()
}

/** Puts back the status an interview replaced, unless anything else has set or relies on it since. */
export async function restoreStatus(
  db: Kysely<DB>,
  { jobId, interviewId }: { jobId: string; interviewId: string },
) {
  const row = await db
    .selectFrom('jobApplierApplications')
    .select(['dataJson', 'version'])
    .where('jobId', '=', jobId)
    .executeTakeFirst()
  if (!row) return
  const { beforeInterview, ...state } = JSON.parse(row.dataJson) as State
  if (beforeInterview?.interviewId !== interviewId) return
  const { interviewId: _, at, ...before } = beforeInterview
  if (state.status !== complete || state.statusSetAt !== at || state.baseline?.at !== at) return
  const other = await db
    .selectFrom('jobApplierInterviews')
    .select('id')
    .where('jobId', '=', jobId)
    .where('id', '!=', interviewId)
    .executeTakeFirst()
  if (other) return
  await db
    .updateTable('jobApplierApplications')
    .set({
      version: row.version + 1,
      // What was not set before is left out again.
      dataJson: JSON.stringify({
        ...state,
        statusSetAt: undefined,
        baseline: undefined,
        ...before,
      }),
    })
    .where('jobId', '=', jobId)
    .execute()
}
