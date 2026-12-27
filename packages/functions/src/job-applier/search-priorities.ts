import type { Kysely } from 'kysely'
import type { z } from 'zod'
import type { DB } from '#job-db/schema.gen.js'
import { BadRequestError } from '#pikku/error'
import {
  FactorScores,
  factors,
  Preferences,
  Ranking,
  Weights,
  type SaveSearchPrioritiesInput,
  type SearchPriorities,
  type Triage,
} from './search-priorities.schemas.js'

type Db = Kysely<DB>

/**
 * Brings points to whole numbers that add up to 100. Each is rounded down, and the points left go
 * to the largest remainders. Of equal ones, the heavier factor comes first, then `factors` decides.
 */
function normalized(points: Weights): Weights {
  const sum = factors.reduce((all, factor) => all + points[factor], 0)
  if (!sum) throw new BadRequestError('At least one factor must count.')
  const exact = factors.map((factor) => {
    const value = (points[factor] * 100) / sum
    // Equal shares can differ in their last digits, which must not decide anything.
    const whole = Math.floor(value + 1e-6)
    return { factor, value, whole, remainder: Math.round((value - whole) * 1e6) }
  })
  const weights = Object.fromEntries(exact.map(({ factor, whole }) => [factor, whole])) as Weights
  const rest = 100 - factors.reduce((all, factor) => all + weights[factor], 0)
  const byRemainder = [...exact].sort((a, b) => b.remainder - a.remainder || b.value - a.value)
  for (const { factor } of byRemainder.slice(0, rest)) weights[factor]++
  return weights
}

/**
 * The weights of a ranking. Of n factors that count, the first gets n points, the next n - 1, and
 * the last 1. Tied factors share the average of their places. A factor that does not matter gets 0.
 * So five factors without a tie weigh 33, 27, 20, 13 and 7.
 */
export function rankingWeights({ order, doesNotMatter }: Ranking): Weights {
  const named = [...order.flat(), ...doesNotMatter]
  if (named.length !== factors.length || new Set(named).size !== factors.length)
    throw new BadRequestError(
      `Name each factor once, in the ranking or as one that does not matter: ${factors.join(', ')}.`,
    )
  const points = Object.fromEntries(factors.map((factor) => [factor, 0])) as Weights
  let left = order.flat().length
  for (const tied of order) {
    for (const factor of tied) points[factor] = left - (tied.length - 1) / 2
    left -= tied.length
  }
  return normalized(points)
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

const rowOf = (db: Db) => db.selectFrom('jobApplierSearchPriorities').selectAll().executeTakeFirst()

/** For setup: whether the person ranked what matters to them, and the weights it gave. */
export async function readSearchPrioritiesState(
  db: Db,
): Promise<{ saved: boolean; weights: Weights | null }> {
  const row = await rowOf(db)
  return { saved: !!row, weights: row ? Weights.parse(JSON.parse(row.weightsJson)) : null }
}

export async function readSearchPriorities(db: Db): Promise<z.infer<typeof SearchPriorities>> {
  const [row, scores] = await Promise.all([
    rowOf(db),
    db.selectFrom('jobApplierJobScores').select(['inputHash', 'scoredHash']).execute(),
  ])
  const waiting = scores.filter((score) => score.scoredHash !== score.inputHash).length
  return {
    saved: !!row,
    weights: row ? Weights.parse(JSON.parse(row.weightsJson)) : null,
    ranking: row?.rankingJson ? Ranking.parse(JSON.parse(row.rankingJson)) : null,
    preferences: row ? Preferences.parse(JSON.parse(row.preferencesJson)) : {},
    savedAt: row?.savedMs ?? null,
    updatedAt: row?.updatedMs ?? null,
    jobs: { scored: scores.length - waiting, waiting },
  }
}

/** Saves the weights and works out every total again from the scores that are already there. */
export async function saveSearchPriorities(
  db: Db,
  input: z.infer<typeof SaveSearchPrioritiesInput>,
) {
  const { ranking: order, doesNotMatter = [], weights: given, preferences } = input
  if (!order === !given) throw new BadRequestError('Give either a ranking or weights.')
  if (given && doesNotMatter.length)
    throw new BadRequestError('With weights, give a factor that does not matter a weight of 0.')
  const ranking = order ? { order, doesNotMatter } : null
  const weights = ranking ? rankingWeights(ranking) : normalized(given!)
  const now = Date.now()
  const row = {
    rankingJson: ranking && JSON.stringify(ranking),
    weightsJson: JSON.stringify(weights),
    updatedMs: now,
  }
  const said = preferences && { preferencesJson: JSON.stringify(preferences) }
  await db.transaction().execute(async (tx) => {
    await tx
      .insertInto('jobApplierSearchPriorities')
      .values({ id: 1, preferencesJson: '{}', savedMs: now, ...row, ...said })
      .onConflict((c) => c.column('id').doUpdateSet({ ...row, ...said }))
      .execute()
    const scored = await tx
      .selectFrom('jobApplierJobScores')
      .select(['jobId', 'factorsJson'])
      .where('factorsJson', 'is not', null)
      .execute()
    for (const { jobId, factorsJson } of scored)
      await tx
        .updateTable('jobApplierJobScores')
        .set({ total: triage(FactorScores.parse(JSON.parse(factorsJson!)), weights).total })
        .where('jobId', '=', jobId)
        .execute()
  })
}
