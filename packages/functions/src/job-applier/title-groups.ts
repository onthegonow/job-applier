import { matchesRole, titleWords } from './job-search.js'

/** The group of every title that fits none of the person's role types. */
export const otherRole = 'other'

/**
 * The person's kind of role that a title fits, by the titles they look for. The one with the most
 * words wins, then the first.
 */
export function roleOf(title: string, roles: { name: string; titles: string[] }[]) {
  const [best] = roles
    .flatMap(({ name, titles }) =>
      titles
        .filter((wanted) => matchesRole(title, [wanted]))
        .map((wanted) => ({ name, words: titleWords(wanted).length })),
    )
    .sort((a, b) => b.words - a.words)
  return best?.name ?? otherRole
}

/**
 * Words that say how senior a job is and never which work it is, in any profession. "Managing",
 * "president" and "executive" are left out: they can be the whole of a title.
 */
const levelWords = new Set(
  (
    'intern trainee apprentice graduate entry junior jr associate assistant mid senior sr staff lead ' +
    'principal group head deputy chief vp svp evp avp director manager founding level ' +
    'leiter leiterin leitender leitende stellvertretender directeur directrice responsable ' +
    'director directora jefe jefa gerente ii iii iv'
  ).split(' '),
)
const allWords = (title: string) =>
  title
    .toLowerCase()
    .split(/[^\p{L}\p{N}+#]+/u)
    .filter(Boolean)

/** The words of a title that say which work it is, whatever the level. "Head of Sales" gives "sales". */
export const workOf = (title: string) =>
  titleWords(title)
    .filter((word) => !levelWords.has(word))
    .sort()
    .join(' ')

type Role = { name: string; titles: string[] }

/** The work that most titles of a role name, or null when they have no words in common. */
function commonWork({ titles }: Role) {
  const works = titles.map(workOf).filter(Boolean)
  const count = (work: string) => works.filter((each) => each === work).length
  const [most] = [...works].sort((a, b) => count(b) - count(a))
  return most && count(most) * 2 >= titles.length ? most : null
}

/**
 * Whether two roles are one kind of work: they have the same name, one is named after a title of
 * the other, they share half the titles of the shorter one, or their titles differ only in the level.
 */
export function sameWork(a: Role, b: Role) {
  const same = (x: string, y: string) => x.trim().toLowerCase() === y.trim().toLowerCase()
  const lists = (one: Role, other: Role) => one.titles.some((title) => same(title, other.name))
  const shared = a.titles.filter((title) => b.titles.some((each) => same(each, title))).length
  const work = commonWork(a)
  return (
    same(a.name, b.name) ||
    lists(a, b) ||
    lists(b, a) ||
    (shared > 0 && shared * 2 >= Math.min(a.titles.length, b.titles.length)) ||
    (work !== null && work === commonWork(b))
  )
}

/** The role that already covers a suggested one: the one of that name, or else of the same work. */
export const covering = <R extends Role>(roles: R[], idea: Role) =>
  roles.find(({ name }) => name.trim().toLowerCase() === idea.name.trim().toLowerCase()) ??
  roles.find((role) => sameWork(role, idea))

/** Whether this names a level and no work, such as "Senior". "Chief of Staff" is a whole title. */
export function isLevelOnly(title: string) {
  const words = allWords(title)
  return words.length > 0 && words.every((word) => levelWords.has(word))
}
