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

/** Whether this names a level and no work, such as "Senior". "Chief of Staff" is a whole title. */
export function isLevelOnly(title: string) {
  const words = allWords(title)
  return words.length > 0 && words.every((word) => levelWords.has(word))
}
