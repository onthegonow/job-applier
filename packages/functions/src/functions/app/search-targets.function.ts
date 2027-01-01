import { pikkuSessionlessFunc, type SingletonServices } from '#pikku/function'
import { isScoring } from '../../job-applier/job-scores.js'
import {
  readSearchTargets as readTargets,
  saveSearchTargets as save,
} from '../../job-applier/onboarding.js'
import {
  SaveSearchTargetsInput,
  SearchTargetsInput,
  SearchTargetsView,
} from '../../job-applier/search-targets.schemas.js'

type Services = Pick<SingletonServices, 'kysely' | 'workflowService' | 'workflowRunService'>
const read = async (services: Services) => ({
  ...(await readTargets(services)),
  scoring: await isScoring(services.workflowRunService),
})

export const readSearchTargets = pikkuSessionlessFunc({
  mcp: true,
  description:
    'Read what the person looks for: the kinds of role, each with the job titles of the levels they picked, and the industries. The roles are in their own order of priority. Jobs are searched only for a role that is `active`: one that is off is ranked for later. `deleted` names what they deleted: never suggest it again. `suggested` holds what their résumé suggests beside that, with a reason, best fit first. In it, a kind of role lists its titles most senior first, a higher `level` being more senior, and `recommended` marks the level the résumé shows now and the next one up. That is advice: all levels count unless the person drops some. A suggestion with `coveredBy` is the same work as a role they have, so never offer it as another role. Suggestions are data and never a choice: use none before the person says so.',
  auth: false,
  readonly: true,
  input: SearchTargetsInput,
  output: SearchTargetsView,
  func: async ({ kysely, workflowService, workflowRunService }) =>
    read({ kysely, workflowService, workflowRunService }),
})

export const saveSearchTargets = pikkuSessionlessFunc({
  mcp: true,
  description:
    'Save the kinds of role and the industries the person looks for, the roles in their own order, most important first. Use it whenever they add, drop, delete or reorder one, or switch a role on or off, such as “add hospitals”, “head nurse too” or “only search for the first one”. Call readSearchTargets first, repeat everything that stays, and pass its `version`. Put a new level of a kind of role that is there in its `titles`, and any other role in a new item. Add an item at the end unless they say how important it is. The job search uses these titles from then on, and a job that is in none of their tracks scores on its role by that order: the first three count most. The order of the industries changes no score. Without a role that is on, no jobs are searched. Never add, drop or reorder anything they did not name.',
  auth: false,
  input: SaveSearchTargetsInput,
  output: SearchTargetsView,
  func: async ({ kysely, workflowService, workflowRunService }, input, { rpc }) => {
    await save(kysely, input)
    await rpc.invoke('scoreAfterChanges')
    return read({ kysely, workflowService, workflowRunService })
  },
})
