import { pikkuWorkflowFunc } from '#pikku/workflow'
import { AssistantCheck, ProviderKey } from '../functions/providers/provider.schemas.js'

// A failed check ends as a failed run whose message is the reason's code. Setup reads it from
// there, so nothing else has to remember how a check went.
export const checkAssistant = pikkuWorkflowFunc({
  description: 'Check that an assistant opens, is signed in and answers one tiny task.',
  auth: false,
  input: ProviderKey,
  output: AssistantCheck,
  func: async (_services, data, { workflow }) => {
    const look = await workflow.do('Look at the app', 'lookAtAssistant', data, {
      retries: 1,
      retryDelay: '2s',
    })
    if (look.problem) throw new Error(look.problem)
    const started = await workflow.do('Start the tiny task', 'startTextCheck', data, {
      retries: 1,
      retryDelay: '2s',
    })
    try {
      const waited = { taskId: started.taskId, provider: started.provider, within: '10min' }
      await workflow.do('Wait for the answer', 'waitForTextTask', waited, {
        retries: 2,
        retryDelay: '2s',
        compensate: false,
      })
      const result = await workflow.do('Read the answer', 'saveTextCheck', started, {
        retries: 1,
        retryDelay: '2s',
      })
      await workflow.do('Clear the task text', 'clearTextTask', started, {
        retries: 2,
        retryDelay: '2s',
      })
      if (!result.correct) throw new Error('wrong_answer')
      return result
    } catch (error) {
      await workflow.do('Settle the failed check', 'clearTextTask', started, {
        retries: 2,
        retryDelay: '2s',
      })
      throw new Error((error as Error).message)
    }
  },
})
