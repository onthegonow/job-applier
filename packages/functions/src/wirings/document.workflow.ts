import { pikkuWorkflowFunc } from '#pikku/workflow'
import { DocumentContext, Proposal } from '../job-applier/outline.schemas.js'
export const generateReviewedDocument = pikkuWorkflowFunc({
  description: 'Generate and independently amend a job document, then fill its unchanged revision.',
  auth: false,
  input: DocumentContext,
  output: Proposal,
  func: async (_, data, { workflow }) => {
    const draft = await workflow.do('Generate', 'generateDocument', data, {
      retries: 1,
      retryDelay: '5s',
    })
    return await workflow.do('Review and amend', 'reviewAndAmendDocument', draft, {
      retries: 1,
      retryDelay: '5s',
    })
  },
})
