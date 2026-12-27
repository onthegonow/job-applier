import { pikkuWorkflowFunc } from '#pikku/workflow'
import { DocumentContext, Proposal } from '../job-applier/outline.schemas.js'

// The first step fixes the assistant for the whole run. The writer and the reviewer are separate
// tasks, so the reviewer never sees the writer's thread. A usage limit on either is waited out as
// `checkUsageLimit` says, then the same work is asked again under a new key.
export const generateReviewedDocument = pikkuWorkflowFunc({
  description: 'Generate and review résumé suggestions or a cover letter.',
  auth: false,
  input: DocumentContext,
  output: Proposal,
  func: async (_, data, { workflow }) => {
    const chosen = await workflow.do('Choose the assistant', 'pickTextProvider', {}, { retries: 0 })
    const write = { provider: chosen.provider, data: data }
    let drafting = await workflow.do('Generate', 'startDocumentDraft', write, {
      retries: 1,
      retryDelay: '5s',
    })
    try {
      await workflow.waitFor('Wait for the draft', {
        check: 'checkTextTask',
        input: drafting,
        until: (task) => task.done,
        every: '15s',
        timeout: '12h',
      })
      const draftLimit = await workflow.do(
        'Check the draft for a limit',
        'checkUsageLimit',
        drafting,
        {
          retries: 2,
          retryDelay: '2s',
        },
      )
      let draftLimited = draftLimit.limited
      let draftWait = draftLimit.wait
      for (const again of draftLimit.rounds) {
        if (draftLimited) {
          await workflow.sleep(`Wait out the usage limit on the draft ${again}`, draftWait)
          drafting = await workflow.do(`Generate again ${again}`, 'startDocumentDraft', write, {
            retries: 1,
            retryDelay: '5s',
          })
          await workflow.waitFor(`Wait for the draft again ${again}`, {
            check: 'checkTextTask',
            input: drafting,
            until: (task) => task.done,
            every: '15s',
            timeout: '12h',
          })
          const draftNext = await workflow.do(
            `Check the draft for a limit again ${again}`,
            'checkUsageLimit',
            drafting,
            {
              retries: 2,
              retryDelay: '2s',
            },
          )
          draftLimited = draftNext.limited
          draftWait = draftNext.wait
        }
      }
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
      const amend = { provider: chosen.provider, data: draft }
      let reviewing = await workflow.do('Review and amend', 'startDocumentReview', amend, {
        retries: 1,
        retryDelay: '5s',
      })
      try {
        await workflow.waitFor('Wait for the review', {
          check: 'checkTextTask',
          input: reviewing,
          until: (task) => task.done,
          every: '15s',
          timeout: '12h',
        })
        const reviewLimit = await workflow.do(
          'Check the review for a limit',
          'checkUsageLimit',
          reviewing,
          {
            retries: 2,
            retryDelay: '2s',
          },
        )
        let reviewLimited = reviewLimit.limited
        let reviewWait = reviewLimit.wait
        for (const again of reviewLimit.rounds) {
          if (reviewLimited) {
            await workflow.sleep(`Wait out the usage limit on the review ${again}`, reviewWait)
            reviewing = await workflow.do(`Review again ${again}`, 'startDocumentReview', amend, {
              retries: 1,
              retryDelay: '5s',
            })
            await workflow.waitFor(`Wait for the review again ${again}`, {
              check: 'checkTextTask',
              input: reviewing,
              until: (task) => task.done,
              every: '15s',
              timeout: '12h',
            })
            const reviewNext = await workflow.do(
              `Check the review for a limit again ${again}`,
              'checkUsageLimit',
              reviewing,
              {
                retries: 2,
                retryDelay: '2s',
              },
            )
            reviewLimited = reviewNext.limited
            reviewWait = reviewNext.wait
          }
        }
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
