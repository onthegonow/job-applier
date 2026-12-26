import { pikkuSessionlessFunc } from '#pikku/function'
import { recordEdit } from '../../learning/learning-store.js'
import { RecordedEdit, SavedEdit } from '../../learning/learning.schemas.js'

export const recordResumeEdit = pikkuSessionlessFunc({
  description: 'Record what the person decided in a résumé save that has already succeeded.',
  auth: false,
  input: SavedEdit,
  output: RecordedEdit,
  func: async ({ kysely }, edit) => ({ events: (await recordEdit(kysely, edit)).length }),
})
