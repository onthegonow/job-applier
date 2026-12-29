import { ConflictError } from '#pikku/error'
import { pikkuSessionlessFunc } from '#pikku/function'
import { readJobSearch } from '../../job-applier/onboarding.js'
import {
  SaveSearchTargetsInput,
  SearchTargetsInput,
  SearchTargetsView,
} from '../../job-applier/search-targets.schemas.js'

export const readSearchTargets = pikkuSessionlessFunc({
  mcp: true,
  description:
    'Read the kinds of role, with their titles, and the industries that the person looks for, each list in their order of priority. `suggested` holds what their résumé suggests beside them.',
  auth: false,
  readonly: true,
  input: SearchTargetsInput,
  output: SearchTargetsView,
  func: async ({ kysely }) => ({
    roles: ((await readJobSearch(kysely))?.roles ?? []).map((name) => ({ name, titles: [name] })),
    industries: [],
    version: 0,
    savedAt: null,
    suggested: { state: 'none' as const, problem: null, roles: [], industries: [] },
  }),
})

export const saveSearchTargets = pikkuSessionlessFunc({
  mcp: true,
  description:
    'Save the kinds of role, with their titles, and the industries that the person looks for, each list in their order of priority.',
  auth: false,
  input: SaveSearchTargetsInput,
  output: SearchTargetsView,
  func: async () => {
    throw new ConflictError('Saving comes with the next commit of this branch.')
  },
})
