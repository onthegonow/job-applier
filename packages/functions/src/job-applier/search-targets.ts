import type { Kysely } from 'kysely'
import type { DB } from '#job-db/schema.gen.js'
import { BadRequestError, ConflictError } from '#pikku/error'
import type { FactorScores } from './search-priorities.schemas.js'
import { SearchTargets, type RoleTarget } from './search-targets.schemas.js'
import { roleOf } from './title-groups.js'

type Db = Kysely<DB>

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()

/** The saved roles and industries. `ranked` says whether the person put them in order. */
export async function readTargets(db: Db) {
  const row = await db.selectFrom('jobApplierSearchTargets').selectAll().executeTakeFirst()
  return {
    ...SearchTargets.parse({
      roles: JSON.parse(row?.rolesJson ?? '[]'),
      industries: JSON.parse(row?.industriesJson ?? '[]'),
    }),
    ranked: row?.ranked === 1,
    version: row?.version ?? 0,
    savedAt: row?.savedMs ?? null,
  }
}

/** Trims names and keeps each kind of role, title and industry once, where it came first. */
function tidy({ roles, industries }: SearchTargets): SearchTargets {
  const kinds: RoleTarget[] = []
  const seen: string[] = []
  const isNew = (text: string) =>
    !!text && !seen.some((each) => same(each, text)) && !!seen.push(text)
  for (const role of roles) {
    const titles = role.titles.map((title) => title.trim()).filter(isNew)
    if (!titles.length) continue
    const name = role.name.trim() || titles[0]
    const known = kinds.find((kind) => same(kind.name, name))
    if (known) known.titles.push(...titles)
    else kinds.push({ name, titles })
  }
  const names = industries.map(({ name }) => name.trim()).filter(Boolean)
  return {
    roles: kinds,
    industries: names
      .filter((name, i) => names.findIndex((each) => same(each, name)) === i)
      .map((name) => ({ name })),
  }
}

/**
 * Saves both lists. With a `version` they are the person's own order, and an outdated one is
 * refused. Without it they come from the job search, which leaves the meaning of the order alone.
 */
export async function writeTargets(tx: Db, input: SearchTargets, version?: number) {
  const before = await readTargets(tx)
  if (version !== undefined && version !== before.version)
    throw new ConflictError(
      'The roles and industries were changed meanwhile. Read them again, then save.',
    )
  const targets = tidy(input)
  if (!SearchTargets.safeParse(targets).success)
    throw new BadRequestError('Save at most 10 kinds of role, with at most 12 titles each.')
  const row = {
    rolesJson: JSON.stringify(targets.roles),
    industriesJson: JSON.stringify(targets.industries),
    ranked: version !== undefined || before.ranked ? 1 : 0,
    version: before.version + 1,
    savedMs: Date.now(),
  }
  await tx
    .insertInto('jobApplierSearchTargets')
    .values({ id: 1, ...row })
    .onConflict((c) => c.column('id').doUpdateSet(row))
    .execute()
}

/** Makes these the titles. One that is known stays with its kind of role, a new one gets its own. */
export async function setTitles(tx: Db, titles: string[]) {
  const { roles, industries } = await readTargets(tx)
  const kept = roles.flatMap((role) => role.titles)
  if (kept.length === titles.length && titles.every((title) => kept.includes(title))) return
  await writeTargets(tx, {
    roles: titles.map((title) => {
      const kind = roles.find((role) => role.titles.some((each) => same(each, title)))
      return { name: kind?.name ?? title, titles: [title] }
    }),
    industries,
  })
}

/** What a place in a list leaves of a score: the first three count most. */
const shareOf = (place: number) => [1, 0.9, 0.8][place] ?? 0.6

/**
 * The scores with the person's order in them: each list lowers only its own factor. What is in no
 * list counts like the last item of it. The assistant judges without the order, so another order
 * is only arithmetic.
 */
export function inOrder(
  scores: FactorScores & { industryTarget?: string | null },
  title: string,
  { roles, industries, ranked }: SearchTargets & { ranked: boolean },
): FactorScores {
  const { industryTarget, ...factors } = scores
  if (!ranked) return factors
  const lowered = (factor: 'role' | 'industry', names: string[], name: string | null) => {
    const { score, reason } = factors[factor]
    if (score === null || !names.length) return factors[factor]
    const place = names.findIndex((each) => name !== null && same(each, name.trim()))
    const share = shareOf(place < 0 ? names.length - 1 : place)
    return { score: Math.round(score * share), reason }
  }
  const kinds = roles.map(({ name }) => name)
  return {
    ...factors,
    role: lowered('role', kinds, roleOf(title, roles)),
    // Scores from before there were industries say nothing about them until they are asked again.
    ...(industryTarget !== undefined && {
      industry: lowered(
        'industry',
        industries.map(({ name }) => name),
        industryTarget,
      ),
    }),
  }
}
