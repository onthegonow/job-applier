import type { SearchTargets } from './search-targets.schemas.js'

type Targets = Pick<SearchTargets, 'roles' | 'industries'>
type Role = Targets['roles'][number]
type Pair = { role: string; industry: string }
/** What a fork says about itself. */
type Fork = { name: string; role: string; industry: string }

/** The words of a text with a space around each, so that only whole ones are found in another. */
const words = (text: string) =>
  ` ${(
    text
      .normalize('NFKC')
      .toLowerCase()
      .match(/[\p{L}\p{M}\p{N}+#]+/gu) ?? []
  ).join(' ')} `
const has = (text: string, phrase: string) => !!phrase.trim() && words(text).includes(words(phrase))
const says = (text: string, phrase: string) =>
  text.split(/\s\p{Pd}+\s|[|/,;:·•()]/u).some((part) => words(part) === words(phrase))

/**
 * The kind of role that a job title or a fork's name is about: the one with the longest of its
 * titles in it, or else the one whose own name stands there by itself.
 */
export function roleOf(text: string, roles: Role[]): Role | undefined {
  let found: { role: Role; length: number } | undefined
  for (const role of roles)
    for (const title of role.titles) {
      const { length } = words(title)
      if (has(text, title) && length > (found?.length ?? 0)) found = { role, length }
    }
  return found?.role ?? roles.find(({ name }) => says(text, name))
}

/** The industries a text names, most important first. "Big tech" does not also count as "Tech". */
export function industriesOf(text: string, industries: Targets['industries']): string[] {
  const found = industries.map(({ name }) => name).filter((name) => has(text, name))
  return found.filter((name) => !found.some((more) => words(more) !== words(name) && has(more, name)))
}

/** Whether a fork is clearly for this role in this industry, by what is saved or by its name. */
export const covers = (fork: Fork, pair: Pair, { roles, industries }: Targets) =>
  roleOf(fork.role || fork.name, roles)?.name === pair.role &&
  industriesOf(fork.industry || `${fork.name}, ${fork.role}`, industries).includes(pair.industry)

const top = 3
/** Top roles × top industries. The places in both lists count the same, and the role breaks ties. */
export const pairs = ({ roles, industries }: Targets): Pair[] =>
  roles
    .slice(0, top)
    .flatMap(({ name: role }, i) =>
      industries.slice(0, top).map(({ name: industry }, j) => ({ role, industry, at: i + j })),
    )
    .sort((a, b) => a.at - b.at)
    .map(({ role, industry }) => ({ role, industry }))
