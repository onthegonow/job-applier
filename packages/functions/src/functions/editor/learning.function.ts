import { pikkuSessionlessFunc } from '#pikku/function'
import { recoverDecisions } from '../../learning/backfill.js'
import { recordEdit } from '../../learning/learning-store.js'
import {
  RecordedEdit,
  RecoverDecisionsInput,
  RecoveredDecisions,
  SavedEdit,
} from '../../learning/learning.schemas.js'

export const recordResumeEdit = pikkuSessionlessFunc({
  description: 'Record what the person decided in a résumé save that has already succeeded.',
  auth: false,
  input: SavedEdit,
  output: RecordedEdit,
  func: async ({ kysely }, edit) => ({ events: (await recordEdit(kysely, edit)).length }),
})

export const recoverResumeDecisions = pikkuSessionlessFunc({
  description: 'Count the résumé decisions old runs can still show, and store them when asked.',
  auth: false,
  input: RecoverDecisionsInput,
  output: RecoveredDecisions,
  func: async ({ kysely }, input) => recoverDecisions(kysely, input),
})
