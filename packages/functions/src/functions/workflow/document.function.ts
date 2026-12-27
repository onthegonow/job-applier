import { ConflictError } from '#pikku/error'
import { editApplication } from '../../job-applier/submission.js'
import { savedLetterPdf } from '../../job-applier/letter-pdf.js'
import { nextRun } from '../../lib/start-once.js'
import { pikkuSessionlessFunc } from '#pikku/function'
import { Proposal, ReviewedDocument } from '../../job-applier/outline.schemas.js'
import { permitsLetter } from '../../job-applier/tracker.js'
import { jobApplierPaths } from '../../job-applier/storage.js'
import { adoptLetter, readDraft } from '../../job-applier/letters.js'
import { indexPassages } from '../../job-applier/document-evidence.js'

export const adoptReviewedDocument = pikkuSessionlessFunc({
  description: 'Save a reviewed cover letter once the person said yes to exactly this text.',
  auth: false,
  input: ReviewedDocument,
  output: Proposal,
  func: async ({ catalogSheets, kysely, logger, workflowService }, { data, result }, { rpc }) => {
    if (data.document === 'resume' || !result.eligible) return result
    if (!(await permitsLetter(catalogSheets, data.id)))
      throw new ConflictError('Capture the cover letter field first.')
    const { current, version } = readDraft(data.id, jobApplierPaths())
    // The yes stands when only the outline or notes changed since, or an empty letter was opened. A
    // letter someone wrote meanwhile refuses it, and so do other sources, in adoptLetter.
    if (version !== data.version && current?.text.trim() && current.text !== result.text)
      return result
    const saved = await editApplication(kysely, data.id, () =>
      adoptLetter({ ...result, version }, data.requirements),
    )
    for (const pdf of await savedLetterPdf({ kysely, catalogSheets, logger }, data.id)) {
      try {
        const next = await nextRun({ kysely, workflowService }, pdf)
        if (next.start)
          await rpc
            .startWorkflow('refreshLetterPdf', pdf.input, next.start)
            .catch(async (error) => {
              if (!(await workflowService?.getRun(next.runId))) throw error
            })
      } catch (error) {
        logger.warn('Cover letter PDF did not start.', error)
      }
    }
    await indexPassages(kysely, data, result, saved.version)
    return { ...result, appliedVersion: saved.version }
  },
})
