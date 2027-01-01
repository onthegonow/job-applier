import { pikkuWorkflowFunc } from '#pikku/workflow'
import { AnswerFillInput, SavedAnswerCount } from '../schemas/forms/forms.schemas.js'

// The shape in `text-task.workflow.ts`. What the rules match shows on the page at once, so a run
// that fails at the assistant takes nothing back. A usage limit is one more such failure: the
// person can start this again.
export const fillSavedAnswers = pikkuWorkflowFunc({
  description:
    'Fill a captured form with earlier answers. It approves only a yes to privacy terms that the person gave in Settings.',
  auth: false,
  input: AnswerFillInput,
  output: SavedAnswerCount,
  func: async (_services, data, { workflow }) => {
    await workflow.do('Answer privacy questions as set in Settings', 'answerPrivacyTerms', data, {
      retries: 2,
      retryDelay: '2s',
    })
    const matched = await workflow.do('Match earlier answers', 'matchSavedAnswers', data, {
      retries: 2,
      retryDelay: '2s',
    })
    if (!matched.ask) return { filled: matched.filled, open: matched.open }
    const chosen = await workflow.do('Choose the assistant', 'pickTextProvider', {}, { retries: 0 })
    const started = await workflow.do(
      'Ask which questions are the same',
      'startAnswerMatchTask',
      { jobId: data.jobId, provider: chosen.provider },
      { retries: 10, retryDelay: '1s' },
    )
    try {
      await workflow.do('Wait for the matches', 'waitForTextTask', started, {
        retries: 2,
        retryDelay: '2s',
        compensate: false,
      })
      const filled = await workflow.do(
        'Save the matches',
        'saveAnswerMatches',
        { jobId: data.jobId, task: started },
        { retries: 2, retryDelay: '5s' },
      )
      await workflow.do('Clear the task text', 'clearTextTask', started, {
        retries: 2,
        retryDelay: '5s',
      })
      return filled
    } catch (error) {
      await workflow.do('Settle the failed task', 'clearTextTask', started, {
        retries: 2,
        retryDelay: '5s',
      })
      throw new Error((error as Error).message)
    }
  },
})
