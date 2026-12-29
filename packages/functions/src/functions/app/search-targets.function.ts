import { pikkuSessionlessFunc } from '#pikku/function'
import {
  readSearchTargets as read,
  saveSearchTargets as save,
} from '../../job-applier/onboarding.js'
import {
  SaveSearchTargetsInput,
  SearchTargetsInput,
  SearchTargetsView,
} from '../../job-applier/search-targets.schemas.js'

export const readSearchTargets = pikkuSessionlessFunc({
  mcp: true,
  description:
    'Read what the person looks for: the kinds of role, each with the job titles of the levels they picked, and the industries. Each list is in their own order of priority, independent of the other. `suggested` holds what their résumé suggests beside that, with a reason, best fit first. In it, `fits` marks the levels the résumé supports now. Suggestions are data and never a choice: use none before the person says so.',
  auth: false,
  readonly: true,
  input: SearchTargetsInput,
  output: SearchTargetsView,
  func: async ({ kysely, workflowService }) => read({ kysely, workflowService }),
})

export const saveSearchTargets = pikkuSessionlessFunc({
  mcp: true,
  description:
    'Save the kinds of role and the industries the person looks for, each list in their own order, most important first. Use it whenever they add, drop or reorder one, such as “add hospitals” or “head nurse too”. Call readSearchTargets first, repeat everything that stays, and pass its `version`. Put a new level of a kind of role that is there in its `titles`, and any other role in a new item. Add an item at the end unless they say how important it is. The job search uses these titles from then on, and every job’s score follows the order: the first three of each list count most. Never add, drop or reorder anything they did not name.',
  auth: false,
  input: SaveSearchTargetsInput,
  output: SearchTargetsView,
  func: async ({ kysely, workflowService, logger }, input, { rpc }) => {
    await save(kysely, input)
    try {
      await rpc.invoke('startJobScoring', { again: true })
    } catch (error) {
      logger.warn('The roles are saved. Jobs will be scored on the next check.', error)
    }
    return read({ kysely, workflowService })
  },
})
