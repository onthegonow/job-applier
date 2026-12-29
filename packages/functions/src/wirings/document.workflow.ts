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
    // Written from the requirements that the assistant read, never silently from the estimate.
    const reading = await workflow.do(
      'Ask for the requirements',
      'askForRequirements',
      { jobId: data.id },
      { retries: 2, retryDelay: '2s' },
    )
    let facts = data
    if (!reading.count) {
      if (reading.state === 'working') {
        await workflow.waitFor('Wait for the requirements', {
          check: 'readRequirementExtraction',
          input: { jobId: data.id },
          until: (r) => r.state !== 'working',
          every: '10s',
          timeout: '24h',
        })
      }
      facts = await workflow.do('Take in the requirements', 'takeInRequirements', data, {
        retries: 2,
        retryDelay: '2s',
      })
    }
    const write = { provider: chosen.provider, data: facts }
    let drafting = await workflow.do('Generate', 'startDocumentDraft', write, {
      retries: 1,
      retryDelay: '5s',
    })
    try {
      await workflow.do('Wait for the draft', 'waitForTextTask', drafting, {
        retries: 2,
        retryDelay: '2s',
        compensate: false,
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
          await workflow.do(`Wait for the draft again ${again}`, 'waitForTextTask', drafting, {
            retries: 2,
            retryDelay: '2s',
            compensate: false,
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
        { data: facts, task: drafting },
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
        await workflow.do('Wait for the review', 'waitForTextTask', reviewing, {
          retries: 2,
          retryDelay: '2s',
          compensate: false,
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
            await workflow.do(`Wait for the review again ${again}`, 'waitForTextTask', reviewing, {
              retries: 2,
              retryDelay: '2s',
              compensate: false,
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
