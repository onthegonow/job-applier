import { pikkuSessionlessFunc } from '#pikku/function'
import { actionItems } from '../../job-applier/action-items.js'
import { ActionList, ActionsInput } from '../../job-applier/action-items.schemas.js'

export const readActionItems = pikkuSessionlessFunc({
  description:
    'List what waits for the person, most urgent first, and record when each item was first seen and when it left.',
  auth: false,
  input: ActionsInput,
  output: ActionList,
  func: async ({ kysely, catalogSheets, workflowService, workflowRunService, logger }) =>
    actionItems({ kysely, catalogSheets, workflowService, workflowRunService, logger }),
})
