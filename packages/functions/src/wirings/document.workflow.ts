import { pikkuWorkflowFunc } from '#pikku/workflow'
import { DocumentContext, Proposal } from '../job-applier/outline.schemas.js'

// The first step fixes the assistant for the whole run. The writer and the reviewer are separate
// tasks, so the reviewer never sees the writer's thread.
export const generateReviewedDocument = pikkuWorkflowFunc({
  description: 'Generate and review résumé suggestions or a cover letter.',
  auth: false,
  input: DocumentContext,
  output: Proposal,
  func: async (_, data, { workflow }) => {
    const chosen = await workflow.do('Choose the assistant', 'pickTextProvider', {}, { retries: 0 })
    const drafting = await workflow.do(
      'Generate',
      'startDocumentDraft',
      { provider: chosen.provider, data: data },
      { retries: 1, retryDelay: '5s' },
    )
    try {
      await workflow.waitFor('Wait for the draft', {
        check: 'checkTextTask',
        input: drafting,
        until: (task) => task.done,
        every: '15s',
        timeout: '12h',
      })
      const draft = await workflow.do(
        'Check the draft',
        'saveDocumentDraft',
        { data: data, task: drafting },
        { retries: 1, retryDelay: '1s' },
      )
      await workflow.do('Clear the draft task', 'clearTextTask', drafting, {
        retries: 2,
        retryDelay: '5s',
      })
      const reviewing = await workflow.do(
        'Review and amend',
        'startDocumentReview',
        { provider: chosen.provider, data: draft },
        { retries: 1, retryDelay: '5s' },
      )
      try {
        await workflow.waitFor('Wait for the review', {
          check: 'checkTextTask',
          input: reviewing,
          until: (task) => task.done,
          every: '15s',
          timeout: '12h',
        })
        const result = await workflow.do(
          'Check the review',
          'saveDocumentReview',
          { data: draft, task: reviewing },
          { retries: 1, retryDelay: '1s' },
        )
        await workflow.do('Clear the review task', 'clearTextTask', reviewing, {
          retries: 2,
          retryDelay: '5s',
        })
        return result
      } catch (error) {
        await workflow.do('Settle the failed review', 'clearTextTask', reviewing, {
          retries: 2,
          retryDelay: '5s',
        })
        throw new Error((error as Error).message)
      }
    } catch (error) {
      await workflow.do('Settle the failed draft', 'clearTextTask', drafting, {
        retries: 2,
        retryDelay: '5s',
      })
      throw new Error((error as Error).message)
    }
  },
})
