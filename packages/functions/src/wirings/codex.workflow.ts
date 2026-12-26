import { pikkuWorkflowFunc } from '#pikku/workflow'
import { TurnRequest, TurnState } from '../job-applier/codex.schemas.js'

export const dispatchCodex = pikkuWorkflowFunc({
  description: 'Carry one saved request from waiting for its job to a recorded outcome.',
  auth: false,
  input: TurnRequest,
  output: TurnState,
  func: async (_services, data, { workflow }) => {
    const claim = await workflow.waitFor('Wait for this job', {
      check: 'claimAssistantTurn',
      input: data,
      until: (r) => r.turn !== 'wait',
      every: '15s',
      timeout: '1h',
    })
    if (claim.result.turn === 'mine') {
      const turn = {
        jobId: data.jobId,
        requestId: data.requestId,
        attempt: claim.result.attempt ?? 1,
      }
      // A crash skips this catch: Pikku ends the run, and the request's next run settles the turn.
      try {
        if (claim.result.review) {
          const review = await workflow.do('Choose the assistant', 'chooseReviewAssistant', turn, {
            retries: 2,
            retryDelay: '2s',
          })
          await workflow.do('Start the review', 'startAssistantReview', review, { retries: 0 })
          await workflow.waitFor('Wait for the review', {
            check: 'checkAssistantReview',
            input: review,
            until: (r) => r.done,
            every: '15s',
            timeout: '12h',
          })
          await workflow.do('Save the review', 'saveAssistantReview', review, {
            retries: 2,
            retryDelay: '2s',
          })
        } else {
          const receipt = await workflow.do('Ask the assistant', 'askAssistantOnce', turn, {
            retries: 0,
          })
          await workflow.do(
            'Save the checked result',
            'saveAssistantResult',
            { ...turn, receipt },
            { retries: 2, retryDelay: '2s' },
          )
        }
      } catch (e) {
        await workflow.do(
          'Settle the failed turn',
          'settleAssistantTurn',
          { ...turn, message: (e as Error).message },
          { retries: 3, retryDelay: '2s' },
        )
      }
    }
    const outcome = await workflow.do('Publish application activity', 'publishCodexOutcome', data, {
      retries: 3,
      retryDelay: '2s',
    })
    if (outcome.state === 'blocked') throw new Error('The request ended as blocked.')
    return outcome
  },
})
