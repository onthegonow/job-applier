import { pikkuWorkflowFunc } from '#pikku/workflow'
import { ReadingInput, ReadingResult, ScoringResult } from '../interviews/interview.schemas.js'

// The shape in `text-task.workflow.ts`: start, wait, save, clear. Steps carry IDs and counts, so
// no word of the transcript or the answer is in the run's history. A usage limit is waited out
// as `checkUsageLimit` says, and the run carries on by itself.
export const readInterviewTranscript = pikkuWorkflowFunc({
  description: 'Find the questions, requirements and answers in an interview transcript.',
  auth: false,
  input: ReadingInput,
  output: ReadingResult,
  func: async (_services, data, { workflow }) => {
    const chosen = await workflow.do('Choose the assistant', 'pickTextProvider', {}, { retries: 0 })
    const ask = {
      interviewId: data.interviewId,
      revision: data.revision,
      provider: chosen.provider,
    }
    let started = await workflow.do('Ask for questions and answers', 'startReadingTask', ask, {
      retries: 2,
      retryDelay: '5s',
    })
    try {
      await workflow.waitFor('Wait for the reading', {
        check: 'checkTextTask',
        input: started,
        until: (task) => task.done,
        every: '15s',
        timeout: '12h',
      })
      // A usage limit is waited out, then the same work is asked again under a new key.
      const limit = await workflow.do('Check for a usage limit', 'checkUsageLimit', started, {
        retries: 2,
        retryDelay: '2s',
      })
      let limited = limit.limited
      let wait = limit.wait
      for (const again of limit.rounds) {
        if (limited) {
          await workflow.sleep(`Wait out the usage limit ${again}`, wait)
          started = await workflow.do(`Ask again ${again}`, 'startReadingTask', ask, {
            retries: 2,
            retryDelay: '5s',
          })
          await workflow.waitFor(`Wait for the reading again ${again}`, {
            check: 'checkTextTask',
            input: started,
            until: (task) => task.done,
            every: '15s',
            timeout: '12h',
          })
          const next = await workflow.do(
            `Check for a usage limit again ${again}`,
            'checkUsageLimit',
            started,
            {
              retries: 2,
              retryDelay: '2s',
            },
          )
          limited = next.limited
          wait = next.wait
        }
      }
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
      // The scoring has a run of its own, so it can fail or be asked for again without the reading.
      await workflow.do('Start scoring the answers', 'scoreAfterReading', data, {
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

// The same shape again. Scoring twice gives the same task or a new answer, never an outside effect.
export const scoreInterviewAnswers = pikkuWorkflowFunc({
  description: 'Score the answers in an interview and say what to prepare for the next round.',
  auth: false,
  input: ReadingInput,
  output: ScoringResult,
  func: async (_services, data, { workflow }) => {
    const chosen = await workflow.do('Choose the assistant', 'pickTextProvider', {}, { retries: 0 })
    const ask = {
      interviewId: data.interviewId,
      revision: data.revision,
      provider: chosen.provider,
    }
    let started = await workflow.do('Ask for scores', 'startScoringTask', ask, {
      retries: 2,
      retryDelay: '5s',
    })
    try {
      await workflow.waitFor('Wait for the scores', {
        check: 'checkTextTask',
        input: started,
        until: (task) => task.done,
        every: '15s',
        timeout: '12h',
      })
      // A usage limit is waited out, then the same work is asked again under a new key.
      const limit = await workflow.do('Check for a usage limit', 'checkUsageLimit', started, {
        retries: 2,
        retryDelay: '2s',
      })
      let limited = limit.limited
      let wait = limit.wait
      for (const again of limit.rounds) {
        if (limited) {
          await workflow.sleep(`Wait out the usage limit ${again}`, wait)
          started = await workflow.do(`Ask again ${again}`, 'startScoringTask', ask, {
            retries: 2,
            retryDelay: '5s',
          })
          await workflow.waitFor(`Wait for the scores again ${again}`, {
            check: 'checkTextTask',
            input: started,
            until: (task) => task.done,
            every: '15s',
            timeout: '12h',
          })
          const next = await workflow.do(
            `Check for a usage limit again ${again}`,
            'checkUsageLimit',
            started,
            {
              retries: 2,
              retryDelay: '2s',
            },
          )
          limited = next.limited
          wait = next.wait
        }
      }
      // Throws the task's own reason, or a timeout when it is still open.
      const result = await workflow.do(
        'Check the scores and save',
        'saveInterviewScores',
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
