import { pikkuWorkflowFunc } from '#pikku/workflow'
import { LetterPdfTicket, LetterPdfResult } from '../job-applier/letter.schemas.js'
export const refreshLetterPdf = pikkuWorkflowFunc({
  description: 'Keep a completed cover letter PDF current without an open editor.',
  auth: false,
  input: LetterPdfTicket,
  output: LetterPdfResult,
  func: async (_services, data, { workflow }) => {
    await workflow.sleep('Let consecutive autosaves settle', '1s')
    return await workflow.do(
      'Render and verify the completed cover letter',
      'renderCompletedLetter',
      data,
      { retries: 2, retryDelay: '3s' },
    )
  },
})
