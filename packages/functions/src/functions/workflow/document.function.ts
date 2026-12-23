import { editApplication } from '../../job-applier/submission.js'
import { pendingLetterPdfs } from '../../job-applier/letter-pdf.js'
import { pikkuSessionlessFunc } from '#pikku/function'
import { DocumentContext, Written, Proposal } from '../../job-applier/outline.schemas.js'
import { writeDocument, reviewAndAmend } from '../../job-applier/document-model.js'
import { context, resumeContext } from '../../job-applier/document-context.js'
import { jobApplierPaths } from '../../job-applier/storage.js'
import { adoptLetter, readDraft } from '../../job-applier/letters.js'
import { indexPassages } from '../../job-applier/document-evidence.js'
import { adoptResume } from '../../job-applier/outline.js'

export const generateDocument = pikkuSessionlessFunc({
  description: 'Draft from the frozen prompt, regional résumé and ranked evidence.',
  auth: false,
  input: DocumentContext,
  output: Written,
  func: async (_, data) => writeDocument(data),
})
export const reviewAndAmendDocument = pikkuSessionlessFunc({
  description:
    'One independent reviewer checks all eight criteria, amends the draft and cites the final text. Fill only a matching revision.',
  auth: false,
  input: Written,
  output: Proposal,
  func: async ({ catalogSheets, kysely, logger }, data, { rpc }) => {
    const result = await reviewAndAmend(data)
    if (!result.eligible) return result
    const services = { catalogSheets, kysely }
    if (data.document === 'resume') {
      const plan = await resumeContext(services, data)
      if (plan.view.contextHash !== data.contextHash || plan.view.version !== data.version)
        return result
      const saved = await editApplication(kysely, data.id, () => adoptResume(plan, result))
      await indexPassages(kysely, data, result, saved.version)
      return { ...result, appliedVersion: saved.version }
    }
    const plan = await context(services, data)
    if (
      plan.view.contextHash !== data.contextHash ||
      readDraft(data.id, jobApplierPaths()).version !== data.version
    )
      return result
    const saved = await editApplication(kysely, data.id, () =>
      adoptLetter(result, data.requirements),
    )
    for (const pdf of await pendingLetterPdfs({ kysely, catalogSheets, logger }, data.id)) {
      await rpc
        .startWorkflow('refreshLetterPdf', pdf)
        .catch(() => logger.warn('Cover letter PDF queued for recovery.'))
    }
    await indexPassages(kysely, data, result, saved.version)
    return { ...result, appliedVersion: saved.version }
  },
})
