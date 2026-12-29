import { hasTerm, titleWords } from './job-search.js'
import type { SearchTargets } from './search-targets.schemas.js'
import { roleOf } from './title-groups.js'

type Targets = Pick<SearchTargets, 'roles' | 'industries'>
type Pair = { role: string; industry: string }
/** What a fork says about itself. */
type Fork = { name: string; role: string; industry: string }

const same = (a: string, b: string) => titleWords(a).join(' ') === titleWords(b).join(' ')

/** The industries a text names, most important first. "Big tech" does not also count as "Tech". */
export function industriesOf(text: string, industries: Targets['industries']): string[] {
  const found = industries.map(({ name }) => name).filter((name) => hasTerm(text, [name]))
  return found.filter((name) => !found.some((more) => !same(more, name) && hasTerm(more, [name])))
}

/** The kind of role a fork is for: by its own name, which stands by itself, or by a title of it. */
function roleOfFork({ name, role }: Fork, roles: Targets['roles']) {
  const parts = (role || name).split(/\s\p{Pd}+\s|[|/,;:·•()]/u)
  const named = roles.find((each) => parts.some((part) => same(part, each.name)))
  return named?.name ?? roleOf(role || name, roles)
}

/** Whether a fork is clearly for this role in this industry, by what is saved or by its name. */
export const covers = (fork: Fork, pair: Pair, { roles, industries }: Targets) =>
  roleOfFork(fork, roles) === pair.role &&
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
