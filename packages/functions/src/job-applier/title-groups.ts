import { matchesRole, titleWords } from './job-search.js'

/** The group of every title that fits none of the person's role types. */
export const otherRole = 'other'

/** The saved role type a title fits. The one with the most words wins, then the first. */
export function roleOf(title: string, roles: string[]) {
  const words = (role: string) => titleWords(role).length
  const [best = otherRole] = roles
    .filter((role) => matchesRole(title, [role]))
    .sort((a, b) => words(b) - words(a))
  return best
}
