import { pikkuWorkflowFunc } from '#pikku/workflow'
import { ReadingInput, ReadingResult } from '../interviews/interview.schemas.js'

// The shape in `text-task.workflow.ts`: start, wait, save, clear. Steps carry IDs and counts, so
// no word of the transcript or the answer is in the run's history.
export const readInterviewTranscript = pikkuWorkflowFunc({
  description: 'Find the questions, requirements and answers in an interview transcript.',
  auth: false,
  input: ReadingInput,
  output: ReadingResult,
  func: async (_services, data, { workflow }) => {
    const chosen = await workflow.do('Choose the assistant', 'pickTextProvider', {}, { retries: 0 })
    const started = await workflow.do(
      'Ask for questions and answers',
      'startReadingTask',
      { interviewId: data.interviewId, revision: data.revision, provider: chosen.provider },
      { retries: 2, retryDelay: '5s' },
    )
    try {
      await workflow.waitFor('Wait for the reading', {
        check: 'checkTextTask',
        input: started,
        until: (task) => task.done,
        every: '15s',
        timeout: '12h',
      })
      // Throws the task's own reason, or a timeout when it is still open.
      const result = await workflow.do(
        'Check the quotes and save',
        'saveInterviewReading',
        { interviewId: data.interviewId, revision: data.revision, task: started },
        { retries: 2, retryDelay: '5s' },
      )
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
