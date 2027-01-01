import type { Kysely } from 'kysely'
import type { z } from 'zod'
import type { DB } from '#job-db/schema.gen.js'
import { BadRequestError, ConflictError } from '#pikku/error'
import { orderWeights } from './ranking-weights.js'
import {
  factors,
  FactorScores,
  JudgedScores,
  Preferences,
  Ranking,
  ScoreChange,
  Weights,
  type ChangeCause,
  type SaveSearchPrioritiesInput,
  type SearchPriorities,
  type Triage,
} from './search-priorities.schemas.js'
import { hasEnded } from './application-status.js'
import { inOrder, readTargets } from './search-targets.js'
import { JobState } from './tracker.schemas.js'
import { places, readTracks, trackOf } from '../scoring/tracks.js'
import type { Standing } from '../scoring/tracks.schemas.js'

type Db = Kysely<DB>

const counting = (weights: Weights | null) => {
  if (!weights) throw new BadRequestError('At least one factor must count.')
  return weights
}

/** The weights of a ranking that names each factor once. */
export function rankingWeights({ order, doesNotMatter }: Ranking): Weights {
  const named = [...order.flat(), ...doesNotMatter]
  if (named.length !== factors.length || new Set(named).size !== factors.length)
    throw new BadRequestError(
      `Name each factor once, in the ranking or as one that does not matter: ${factors.join(', ')}.`,
    )
  return counting(orderWeights(order))
}

/** The weighted average of the known factors. Without a score, a factor’s weight goes to the rest. */
export function triage(scores: FactorScores, weights: Weights): z.infer<typeof Triage> {
  const known = factors.filter((factor) => scores[factor].score !== null)
  const weight = known.reduce((all, factor) => all + weights[factor], 0)
  const points = known.reduce((all, factor) => all + weights[factor] * scores[factor].score!, 0)
  return {
    total: weight ? Math.round((points / weight) * 10) / 10 : null,
    factors: scores,
    unknown: factors.filter((factor) => !known.includes(factor)),
  }
}

/** How long a change of a score is shown. */
const shownFor = 7 * 86_400_000
/** Presses that follow each other within this time are one change. */
const oneChange = 60 * 60_000

/** The change to show once this total replaces the one of the row. The same total leaves it. */
export function changeOf(
  { total: before, changeJson }: { total: number | null; changeJson: string | null },
  total: number | null,
  change: Pick<ScoreChange, 'causes' | 'factors'>,
): string | null {
  if (total === before) return changeJson
  if (total === null || before === null || !change.causes.length) return null
  const last = changeJson ? ScoreChange.parse(JSON.parse(changeJson)) : null
  const own = ['weights', 'order']
  const goesOn =
    last &&
    Date.now() - last.atMs < oneChange &&
    [...last.causes, ...change.causes].every((cause) => own.includes(cause))
  const from = goesOn ? last.before : before
  if (from === total) return null
  const causes = [...new Set([...(goesOn ? last.causes : []), ...change.causes])]
  return JSON.stringify({ before: from, causes, factors: change.factors, atMs: Date.now() })
}

/** Every job that has scores or that the person decided on, as their tracks and order leave it. */
export async function judgedJobs(db: Db) {
  const [tracks, targets, rows] = await Promise.all([
    readTracks(db),
    readTargets(db),
    db
      .selectFrom('jobApplierJobs as j')
      .innerJoin('jobApplierApplications as a', 'a.jobId', 'j.jobId')
      .leftJoin('jobApplierJobScores as s', 's.jobId', 'j.jobId')
      .select(['j.jobId', 'j.title', 'j.detailsJson', 'a.dataJson'])
      .select(['s.factorsJson', 's.total', 's.changeJson'])
      .execute(),
  ])
  return rows.map(({ factorsJson, dataJson, detailsJson, ...row }) => {
    const state = JobState.parse(JSON.parse(dataJson))
    const answer = factorsJson && JudgedScores.parse(JSON.parse(factorsJson))
    const track = trackOf(tracks, state.trackChoice, answer ? answer.track : undefined)
    return {
      ...row,
      state,
      track,
      found: String(JSON.parse(detailsJson).entered ?? ''),
      // Only the factors: what else the answer holds is no score.
      factors: answer
        ? inOrder(FactorScores.parse(answer), row.title, targets, track.track !== null)
        : null,
    }
  })
}

/** Works out every total again from the scores that are there. The assistant is not asked. */
export async function updateTotals(tx: Db, cause?: ChangeCause) {
  const [{ weights }, jobs] = await Promise.all([saved(tx), judgedJobs(tx)])
  if (!weights) return
  for (const row of jobs) {
    if (!row.factors) continue
    const { total } = triage(row.factors, weights)
    if (total === row.total) continue
    await tx
      .updateTable('jobApplierJobScores')
      .set({
        total,
        changeJson: changeOf(row, total, { causes: cause ? [cause] : [], factors: [] }),
      })
      .where('jobId', '=', row.jobId)
      .execute()
  }
}

/** How each job scored and where it stands in its track, by job. */
export async function readStandings(db: Db) {
  const [{ weights }, jobs] = await Promise.all([saved(db), judgedJobs(db)])
  const since = Date.now() - shownFor
  const all = jobs.map(({ factors, total, changeJson, state, ...job }) => {
    const change = changeJson ? ScoreChange.parse(JSON.parse(changeJson)) : undefined
    return {
      ...job,
      compared: !state.hiddenFromTracker && !state.applied && !hasEnded(state.status),
      triage:
        factors && weights
          ? {
              ...triage(factors, weights),
              total,
              ...(change && change.atMs > since && { change }),
            }
          : undefined,
    }
  })
  const { placeOf, sizeOf } = places(
    all
      .filter(({ compared }) => compared)
      .map(({ jobId, track, found, triage: scored }) => ({
        ...{ jobId, found },
        track: track.track,
        total: scored?.total ?? null,
      })),
  )
  return new Map(
    all.map(({ jobId, triage: scored, track }) => [
      jobId,
      {
        triage: scored satisfies z.infer<typeof Triage> | undefined,
        standing: {
          ...track,
          place: placeOf.get(jobId) ?? null,
          of: sizeOf(track.track),
        } satisfies Standing,
      },
    ]),
  )
}
export type JobStanding = { triage?: z.infer<typeof Triage>; standing: Standing }

/** The row, and its weights. A person who skipped the ranking has a row whose weights are null. */
async function saved(db: Db) {
  const row = await db.selectFrom('jobApplierSearchPriorities').selectAll().executeTakeFirst()
  const weights = row ? Weights.nullable().parse(JSON.parse(row.weightsJson)) : null
  return { row, weights, state: { saved: !!weights, skipped: !!row && !weights } }
}

/** For setup: whether the person ranked what matters to them or skipped it, and the weights. */
export async function readSearchPrioritiesState(
  db: Db,
): Promise<{ saved: boolean; skipped: boolean; weights: Weights | null }> {
  const { state, weights } = await saved(db)
  return { ...state, weights }
}

export async function readSearchPriorities(db: Db): Promise<z.infer<typeof SearchPriorities>> {
  const [{ row, weights, state }, scores] = await Promise.all([
    saved(db),
    db.selectFrom('jobApplierJobScores').select(['inputHash', 'scoredHash']).execute(),
  ])
  const waiting = scores.filter((score) => score.scoredHash !== score.inputHash).length
  return {
    ...state,
    weights,
    ranking: row?.rankingJson ? Ranking.parse(JSON.parse(row.rankingJson)) : null,
    preferences: row ? Preferences.parse(JSON.parse(row.preferencesJson)) : {},
    savedAt: (weights && row?.savedMs) ?? null,
    updatedAt: (weights && row?.updatedMs) ?? null,
    jobs: { scored: scores.length - waiting, waiting },
  }
}

/** Keeps that the person was asked and skipped the ranking. One that is saved stays. */
async function skipSearchPriorities(db: Db) {
  const now = Date.now()
  await db
    .insertInto('jobApplierSearchPriorities')
    .values({ id: 1, weightsJson: 'null', preferencesJson: '{}', savedMs: now, updatedMs: now })
    .onConflict((c) => c.column('id').doNothing())
    .execute()
}

/** Saves the weights and works out every total again from the scores that are already there. */
export async function saveSearchPriorities(
  db: Db,
  input: z.infer<typeof SaveSearchPrioritiesInput>,
) {
  const { ranking: order, doesNotMatter = [], weights: given, preferences, updatedAt, skip } = input
  if (skip) {
    if (order || given || preferences || doesNotMatter.length)
      throw new BadRequestError('Give `skip` alone, or leave it out.')
    return skipSearchPriorities(db)
  }
  if (!order === !given) throw new BadRequestError('Give either a ranking or weights.')
  if (given && doesNotMatter.length)
    throw new BadRequestError('With weights, give a factor that does not matter a weight of 0.')
  const ranking = order ? { order, doesNotMatter } : null
  const weights = ranking
    ? rankingWeights(ranking)
    : counting(factors.some((factor) => given![factor]) ? given! : null)
  const now = Date.now()
  const row = {
    rankingJson: ranking && JSON.stringify(ranking),
    weightsJson: JSON.stringify(weights),
    updatedMs: now,
  }
  const said = preferences && { preferencesJson: JSON.stringify(preferences) }
  await db.transaction().execute(async (tx) => {
    if (updatedAt !== undefined && updatedAt !== (await saved(tx)).row?.updatedMs)
      throw new ConflictError('The ranking was changed meanwhile. Read it again, then save.')
    // A skip before this is no earlier ranking.
    await tx.deleteFrom('jobApplierSearchPriorities').where('weightsJson', '=', 'null').execute()
    await tx
      .insertInto('jobApplierSearchPriorities')
      .values({ id: 1, preferencesJson: '{}', savedMs: now, ...row, ...said })
      .onConflict((c) => c.column('id').doUpdateSet({ ...row, ...said }))
      .execute()
    await updateTotals(tx, 'weights')
  })
}
