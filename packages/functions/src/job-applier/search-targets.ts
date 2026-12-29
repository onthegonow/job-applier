import type { Kysely } from 'kysely'
import { z } from 'zod'
import type { DB } from '#job-db/schema.gen.js'
import { BadRequestError, ConflictError } from '#pikku/error'
import type { FactorScores } from './search-priorities.schemas.js'
import {
  SearchTargets,
  targetLimits,
  type DeletedTargets,
  type SaveSearchTargetsInput,
  type UsedTargets,
} from './search-targets.schemas.js'
import { isLevelOnly, roleOf } from './title-groups.js'

type Db = Kysely<DB>

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()
const has = (names: string[], name: string) => names.some((each) => same(each, name))

const Kind = z.enum(['role', 'title', 'industry'])
/** Something the person deleted. It stays in the stored list, so that no suggestion brings it back. */
const Deleted = z.object({ deleted: Kind, name: z.string() })
const isDeleted = (entry: object): entry is z.infer<typeof Deleted> => 'deleted' in entry
const deletedOf = (kind: z.infer<typeof Kind>, names: string[]) =>
  names.map((name) => ({ deleted: kind, name }))

/**
 * All that the person has in the two lists, for Settings. What works with the roles reads them with
 * `readTargets`. `ranked` says whether the person put them in order.
 */
export async function readAllTargets(db: Db) {
  const row = await db.selectFrom('jobApplierSearchTargets').selectAll().executeTakeFirst()
  const roles: object[] = JSON.parse(row?.rolesJson ?? '[]')
  const industries: object[] = JSON.parse(row?.industriesJson ?? '[]')
  const gone = [...roles, ...industries].filter(isDeleted)
  const names = (kind: z.infer<typeof Kind>) =>
    gone.filter(({ deleted }) => deleted === kind).map(({ name }) => name)
  return {
    ...SearchTargets.parse({
      // A role from before there was a switch was searched for.
      roles: roles.filter((entry) => !isDeleted(entry)).map((role) => ({ active: true, ...role })),
      industries: industries.filter((entry) => !isDeleted(entry)),
      deleted: { roles: names('role'), titles: names('title'), industries: names('industry') },
    }),
    ranked: row?.ranked === 1,
    version: row?.version ?? 0,
    savedAt: row?.savedMs ?? null,
  }
}

/** What to search for now: never a role that is off, and never anything deleted. */
export async function readTargets(db: Db): Promise<UsedTargets> {
  const { roles, industries, ranked } = await readAllTargets(db)
  return {
    roles: roles.filter(({ active }) => active).map(({ name, titles }) => ({ name, titles })),
    industries,
    ranked,
  }
}

type Given = Omit<z.infer<typeof SaveSearchTargetsInput>, 'version'>

/**
 * Trims names and keeps each kind of role, title and industry once, where it came first. One role
 * is always on, and nothing that is in a list counts as deleted.
 */
function tidy({ roles, industries, deleted }: Given, before: SearchTargets): SearchTargets {
  const kinds: Given['roles'] = []
  const seen: string[] = []
  const isNew = (text: string) => !!text && !has(seen, text) && !!seen.push(text)
  for (const role of roles) {
    const titles = role.titles.map((title) => title.trim()).filter(isNew)
    if (!titles.length) continue
    const name = role.name.trim() || titles[0]
    const known = kinds.find((kind) => same(kind.name, name))
    if (known) known.titles.push(...titles)
    else kinds.push({ name, titles, active: role.active })
  }
  const isOn = ({ name, active }: Given['roles'][number]) =>
    active ?? before.roles.find((role) => same(role.name, name))?.active ?? false
  const none = !kinds.some(isOn)
  const names = industries.map(({ name }) => name.trim()).filter(Boolean)
  const once = (all: string[]) => all.filter((name, i) => all.findIndex((x) => same(x, name)) === i)
  const gone = (kind: keyof DeletedTargets, there: string[]) =>
    once((deleted ?? before.deleted)[kind].map((name) => name.trim()).filter(Boolean))
      .filter((name) => !has(there, name))
      .slice(-targetLimits.deleted)
  return {
    roles: kinds.map((kind, i) => ({ ...kind, active: isOn(kind) || (none && i === 0) })),
    industries: once(names).map((name) => ({ name })),
    deleted: {
      roles: gone(
        'roles',
        kinds.map(({ name }) => name),
      ),
      titles: gone('titles', seen),
      industries: gone('industries', names),
    },
  }
}

/** The suggestions without what the person deleted. */
export function withoutDeleted<
  Ideas extends {
    roles: { text: string; titles: { title: string }[] }[]
    industries: { text: string }[]
  },
>(ideas: Ideas, { roles, titles, industries }: DeletedTargets): Ideas {
  return {
    ...ideas,
    roles: ideas.roles
      .filter(({ text }) => !has(roles, text))
      .map((role) => ({ ...role, titles: role.titles.filter(({ title }) => !has(titles, title)) }))
      .filter((role) => role.titles.length),
    industries: ideas.industries.filter(({ text }) => !has(industries, text)),
  }
}

/**
 * Saves both lists. With a `version` they are the person's own order, and an outdated one is
 * refused. Without it they come from the job search, which leaves the meaning of the order alone.
 */
export async function writeTargets(tx: Db, input: Given, version?: number) {
  const before = await readAllTargets(tx)
  if (version !== undefined && version !== before.version)
    throw new ConflictError(
      'The roles and industries were changed meanwhile. Read them again, then save.',
    )
  const targets = tidy(input, before)
  if (!SearchTargets.safeParse(targets).success)
    throw new BadRequestError(
      `Save at most ${targetLimits.list} kinds of role, with at most ${targetLimits.titles} titles each.`,
    )
  const { roles, industries, deleted } = targets
  const there = before.roles.flatMap(({ titles }) => titles)
  const level = roles
    .flatMap(({ titles }) => titles)
    .find((title) => isLevelOnly(title) && !has(there, title))
  if (level)
    throw new BadRequestError(
      `“${level}” is a level and would match any kind of work. Save the whole title, such as “Head Nurse” instead of “Head”.`,
    )
  const row = {
    rolesJson: JSON.stringify([
      ...roles,
      ...deletedOf('role', deleted.roles),
      ...deletedOf('title', deleted.titles),
    ]),
    industriesJson: JSON.stringify([...industries, ...deletedOf('industry', deleted.industries)]),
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

/**
 * Makes these the titles to search for. One that is known stays with its kind of role, a new one
 * gets its own. Roles that are off stay where they are.
 */
export async function setTitles(tx: Db, titles: string[]) {
  const { roles, industries } = await readAllTargets(tx)
  const kept = roles.filter(({ active }) => active).flatMap((role) => role.titles)
  if (kept.length === titles.length && titles.every((title) => kept.includes(title))) return
  const named = titles.map((title) => {
    const kind = roles.find((role) => has(role.titles, title))
    return { name: kind?.name ?? title, titles: [title], active: true }
  })
  const off = roles.filter(
    ({ name, active }) => !active && !named.some((each) => same(each.name, name)),
  )
  await writeTargets(tx, { roles: [...named, ...off], industries })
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
  { roles, industries, ranked }: UsedTargets,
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
