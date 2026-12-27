import { editApplication } from '../../job-applier/submission.js'
import { savedLetterPdf } from '../../job-applier/letter-pdf.js'
import { nextRun } from '../../lib/start-once.js'
import { pikkuSessionlessFunc } from '#pikku/function'
import { Proposal, ReviewedDocument } from '../../job-applier/outline.schemas.js'
import { context } from '../../job-applier/document-context.js'
import { jobApplierPaths } from '../../job-applier/storage.js'
import { adoptLetter, readDraft } from '../../job-applier/letters.js'
import { indexPassages } from '../../job-applier/document-evidence.js'

export const adoptReviewedDocument = pikkuSessionlessFunc({
  description: 'Keep résumé suggestions for a decision, or fill a letter that did not change.',
  auth: false,
  input: ReviewedDocument,
  output: Proposal,
  func: async (
    { catalogSheets, kysely, content, logger, workflowService },
    { data, result },
    { rpc },
  ) => {
    // The durable workflow output is the proposal. Only an explicit user decision
    // can write résumé text. Pending suggestions are never evidence.
    if (data.document === 'resume' || !result.eligible) return result
    const services = { catalogSheets, kysely, content }
    const plan = await context(services, data)
    if (
      plan.view.contextHash !== data.contextHash ||
      readDraft(data.id, jobApplierPaths()).version !== data.version
    )
      return result
    const saved = await editApplication(kysely, data.id, () =>
      adoptLetter(result, data.requirements),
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
