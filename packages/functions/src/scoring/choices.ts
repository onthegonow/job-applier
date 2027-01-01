import type { Insertable, Kysely } from 'kysely'
import type { DB } from '#job-db/schema.gen.js'
import { readStandings, type JobStanding } from '../job-applier/search-priorities.js'

type Db = Kysely<DB>
export type ChoiceKind = Insertable<DB['jobApplierJobChoices']>['kind']

/** Keeps what the person chose, with the scores and the place the job had when they did. */
export async function recordChoice(
  tx: Db,
  jobId: string,
  kind: ChoiceKind,
  { triage, standing }: JobStanding,
) {
  await tx
    .insertInto('jobApplierJobChoices')
    .values({
      ...{ jobId, kind },
      trackId: standing.track,
      place: standing.place,
      trackSize: standing.of,
      total: triage?.total ?? null,
      factorsJson: triage ? JSON.stringify(triage.factors) : null,
      recovered: 0,
      atMs: Date.now(),
    })
    .execute()
}

/** The choices that still stand, oldest first. An archived job that was restored was no choice. */
export async function standingChoices(db: Db) {
  const rows = await db.selectFrom('jobApplierJobChoices').selectAll().orderBy('choiceId').execute()
  const restored = new Map(
    rows.flatMap(({ kind, jobId, choiceId }) => (kind === 'restore' ? [[jobId, choiceId]] : [])),
  )
  return rows.filter(
    ({ kind, jobId, choiceId }) =>
      kind !== 'restore' && !(kind === 'archive' && choiceId < (restored.get(jobId) ?? 0)),
  )
}

/** Gives choices from before they were kept the first scores of their jobs. */
export async function completeChoices(tx: Db, jobIds: string[]) {
  if (!jobIds.length) return
  const rows = await tx
    .selectFrom('jobApplierJobChoices')
    .select(['choiceId', 'jobId'])
    .where('jobId', 'in', jobIds)
    .where('recovered', '=', 1)
    .where('factorsJson', 'is', null)
    .execute()
  if (!rows.length) return
  const standings = await readStandings(tx)
  for (const { choiceId, jobId } of rows) {
    const { triage, standing } = standings.get(jobId) ?? {}
    if (!triage) continue
    await tx
      .updateTable('jobApplierJobChoices')
      .set({
        trackId: standing?.track ?? null,
        total: triage.total,
        factorsJson: JSON.stringify(triage.factors),
      })
      .where('choiceId', '=', choiceId)
      .execute()
  }
}
