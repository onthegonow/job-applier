import { editApplication } from '../../job-applier/submission.js'
import { savedLetterPdf } from '../../job-applier/letter-pdf.js'
import { nextRun } from '../../lib/start-once.js'
import { pikkuSessionlessFunc } from '#pikku/function'
import {
  DocumentContext,
  Proposal,
  ReviewedDocument,
  Written,
} from '../../job-applier/outline.schemas.js'
import { writeDocument, reviewAndAmend } from '../../job-applier/document-model.js'
import { context } from '../../job-applier/document-context.js'
import { jobApplierPaths } from '../../job-applier/storage.js'
import { adoptLetter, readDraft } from '../../job-applier/letters.js'
import { indexPassages } from '../../job-applier/document-evidence.js'
import { preferencesFor } from '../../learning/preferences.js'
import { recordSuggestions } from '../../learning/learning-store.js'

// The next two do whole stages for runs saved before the assistant could be chosen.
export const generateDocument = pikkuSessionlessFunc({
  description: 'Draft from the frozen prompt, regional résumé and ranked evidence.',
  auth: false,
  input: DocumentContext,
  output: Written,
  func: async ({ kysely, logger }, data, { workflowStep }) => {
    const preferences = await preferencesFor({ kysely, logger }, data, workflowStep?.runId)
    return writeDocument(data, undefined, preferences)
  },
})
export const reviewAndAmendDocument = pikkuSessionlessFunc({
  description:
    'One independent reviewer checks all eight criteria, amends the draft and cites the final text. Return résumé suggestions or fill a matching letter revision.',
  auth: false,
  input: Written,
  output: Proposal,
  func: async ({ kysely, logger }, data, { rpc, workflowStep }) => {
    const preferences = await preferencesFor({ kysely, logger }, data, workflowStep?.runId)
    const result = await reviewAndAmend(data, undefined, preferences)
    await recordSuggestions({ kysely, logger }, data, result, workflowStep?.runId)
    return rpc.invoke('adoptReviewedDocument', { data, result })
  },
})
export const adoptReviewedDocument = pikkuSessionlessFunc({
  description: 'Keep résumé suggestions for a decision, or fill a letter that did not change.',
  auth: false,
  input: ReviewedDocument,
  output: Proposal,
  func: async ({ catalogSheets, kysely, logger, workflowService }, { data, result }, { rpc }) => {
    // The durable workflow output is the proposal. Only an explicit user decision
    // can write résumé text. Pending suggestions are never evidence.
    if (data.document === 'resume' || !result.eligible) return result
    const services = { catalogSheets, kysely }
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
