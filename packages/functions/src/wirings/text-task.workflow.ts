import { pikkuWorkflowFunc } from '#pikku/workflow'
import { TextCheckInput, TextCheckResult } from '../functions/assistant/text-task.schemas.js'

// The shape of every text task, whichever provider does it: start, wait, save, clear. A
// provider that answers at once is ready on the first check. The wait covers a desktop
// assistant that is closed or busy, so it is long.
export const checkText = pikkuWorkflowFunc({
  description: 'Check a text provider with one synthetic task.',
  auth: false,
  input: TextCheckInput,
  output: TextCheckResult,
  func: async (_services, data, { workflow }) => {
    const started = await workflow.do('Start the task', 'startTextCheck', data, {
      retries: 2,
      retryDelay: '5s',
    })
    try {
      await workflow.waitFor('Wait for the answer', {
        check: 'checkTextTask',
        input: started,
        until: (task) => task.done,
        every: '30s',
        timeout: '12h',
      })
      // Throws the task's own reason, or a timeout when it is still open.
      const result = await workflow.do('Save the answer', 'saveTextCheck', started, {
        retries: 2,
        retryDelay: '5s',
      })
      await workflow.do('Clear the task text', 'clearTextTask', started, {
        retries: 2,
        retryDelay: '5s',
      })
      return result
    } catch (error) {
      await workflow.do('Settle the failed task', 'clearTextTask', started, {
        retries: 2,
        retryDelay: '5s',
      })
      throw new Error((error as Error).message)
    }
  },
})
