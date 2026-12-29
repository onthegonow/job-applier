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
