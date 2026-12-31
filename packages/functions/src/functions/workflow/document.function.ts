import { ConflictError } from '#pikku/error'
import { pikkuSessionlessFunc } from '#pikku/function'
import { indexPassages } from '../../job-applier/document-evidence.js'
import { keepLetterFindings, placeLetter } from '../../job-applier/letters.js'
import { PlacedLetter, ReviewedDocument } from '../../job-applier/outline.schemas.js'
import { editApplication } from '../../job-applier/submission.js'
import { permitsLetter } from '../../job-applier/tracker.js'

export const placeReviewedLetter = pikkuSessionlessFunc({
  description:
    'Put a reviewed cover letter in the editor: as the text of an empty letter, or as suggestions on the one that is there.',
  auth: false,
  input: ReviewedDocument,
  output: PlacedLetter,
  func: async ({ catalogSheets, kysely }, { data, result }, { rpc, workflowStep }) => {
    if (!workflowStep) throw new ConflictError('This runs only as a workflow step')
    // One that its reviewer did not pass is never put in. The run says why.
    if (!result.eligible) return { state: 'rejected' as const }
    if (!(await permitsLetter(catalogSheets, data.id)))
      throw new ConflictError('Capture the cover letter field first.')
    const { text, version } = await editApplication(kysely, data.id, async () => {
      const placed = await placeLetter(kysely, result, workflowStep.runId)
      if (placed.text === result.text) keepLetterFindings(result, data.requirements)
      return placed
    })
    if (text !== result.text) return { state: 'suggested' as const }
    await indexPassages(kysely, data, result, version)
    await rpc.invoke('refreshLetterPdfSoon', { id: data.id })
    return { state: 'saved' as const }
  },
})
