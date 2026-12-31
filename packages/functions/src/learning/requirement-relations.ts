// Which requirements are the same or overlap, as the assistant judged and the app saved it
// (`similar-requirements.ts` asks). The table and both writers read it here, so they all agree.
import type { z } from 'zod'
import { requirementId } from '../job-applier/requirements.js'
import type { Comparison, ComparisonAnswer } from './learning.schemas.js'
import type { Db } from './learning-store.js'
import type { removedMatches } from './removed-matches.js'

type Requirement = { id: string; text: string }
type Shown = Requirement & { status: 'covered' | 'partial' }
export type Judged = { relation: 'same' | 'overlapping'; part: string; reason: string }
/** `judged` is null when the line was matched to this very requirement. */
export type Link = { shown: Shown; judged: Judged | null }

/** Every pair that was compared, whatever came of it, for these requirements. */
export async function comparedWith(db: Db, keys: string[]) {
  const pairs = keys.length
    ? await db
        .selectFrom('jobApplierRequirementComparisons as a')
        .innerJoin('jobApplierRequirementComparisons as b', (join) =>
          join.onRef('a.comparisonId', '=', 'b.comparisonId').onRef('a.side', '!=', 'b.side'),
        )
        .select(['a.requirement as one', 'b.requirement as other'])
        .distinct()
        .where('a.requirement', 'in', keys)
        .execute()
    : []
  const compared = new Set(pairs.map(({ one, other }) => one + other))
  return (one: string, other: string) => compared.has(one + other)
}

/** Saves one judgement as a whole. A pair that was judged before keeps what was said then. */
export async function saveComparison(
  db: Db,
  comparisonId: string,
  { requirements, earlier }: z.infer<typeof Comparison>,
  { matches }: z.infer<typeof ComparisonAnswer>,
) {
  const key = (list: Requirement[], label: string) => list[Number(label.slice(1)) - 1].id
  const known = await comparedWith(
    db,
    requirements.map(({ id }) => id),
  )
  const found = matches.flatMap(({ requirement, earlier: before, relation, part, reason }) => {
    const pair = [key(requirements, requirement), key(earlier, before)] as const
    if (known(...pair)) return []
    const [one, other] = pair[0] < pair[1] ? pair : [pair[1], pair[0]]
    const all = relation === 'same'
    return [{ one, other, relation, part: all ? '' : part, reason, judgedMs: Date.now() }]
  })
  const sides = [
    ...requirements.map(({ id }) => ({ comparisonId, side: 'job' as const, requirement: id })),
    ...earlier.map(({ id }) => ({ comparisonId, side: 'earlier' as const, requirement: id })),
  ]
  await db.transaction().execute(async (tx) => {
    // SQLite limits the values of one statement.
    for (let i = 0; i < found.length; i += 100)
      await tx
        .insertInto('jobApplierRequirementRelations')
        .values(found.slice(i, i + 100))
        .onConflict((c) => c.doNothing())
        .execute()
    await tx
      .insertInto('jobApplierRequirementComparisons')
      .values(sides)
      .onConflict((c) => c.doNothing())
      .execute()
  })
  return found.length
}

/**
 * Says how a line that shows some requirements answers another one: by an exact match first, then
 * by one that is the same, then by one that overlaps. `refused` when the person said that it does
 * not show this requirement, or one that is the same. What they said counts for more than any
 * judgement, but a match of the line to this very requirement falls only when they removed that one.
 */
export async function requirementLinks(
  db: Db,
  removed: Awaited<ReturnType<typeof removedMatches>>,
) {
  const rows = await db.selectFrom('jobApplierRequirementRelations').selectAll().execute()
  const related = new Map<string, Map<string, Judged>>()
  for (const { one, other, relation, part, reason } of rows)
    for (const [from, to] of [
      [one, other],
      [other, one],
    ])
      related.set(from, (related.get(from) ?? new Map()).set(to, { relation, part, reason }))
  const keys = new Map<string, string>()
  const keyOf = (text: string) => {
    const key = keys.get(text) ?? requirementId(text)
    keys.set(text, key)
    return key
  }
  return (
    requirement: Requirement,
    line: string,
    shows: Shown[],
  ): { refused: boolean; link?: Link } => {
    if (removed([line], requirement)) return { refused: true }
    const key = keyOf(requirement.text)
    const full = [...shows].sort((a, b) => a.status.localeCompare(b.status))
    const exact = full.find(({ id, text }) => id === requirement.id || keyOf(text) === key)
    if (exact) return { refused: false, link: { shown: exact, judged: null } }
    const others = [...(related.get(key) ?? [])]
    if (others.some(([id, { relation }]) => relation === 'same' && removed([line], { id })))
      return { refused: true }
    const near = full.flatMap((shown) => {
      const judged = related.get(key)?.get(keyOf(shown.text))
      return judged ? [{ shown, judged }] : []
    })
    return {
      refused: false,
      link: near.find(({ judged }) => judged.relation === 'same') ?? near[0],
    }
  }
}
