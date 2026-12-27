import { pikkuWorkflowFunc } from '#pikku/workflow'
import { JobBatchInput, JobScoresSaved } from '../job-applier/search-priorities.schemas.js'

// The shape in `text-task.workflow.ts`. One run for each batch of jobs, so one that fails shows
// there and holds up no other.
export const scoreJobs = pikkuWorkflowFunc({
  description: 'Score a few new jobs by what matters to the person.',
  auth: false,
  input: JobBatchInput,
  output: JobScoresSaved,
  func: async (_services, data, { workflow }) => {
    const chosen = await workflow.do('Choose the assistant', 'pickTextProvider', {}, { retries: 0 })
    const ask = { batch: data.batch, provider: chosen.provider }
    let started = await workflow.do('Ask for the scores', 'startJobScoresTask', ask, {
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
      const limit = await workflow.do('Check for a usage limit', 'checkUsageLimit', started, {
        retries: 2,
        retryDelay: '2s',
      })
      let limited = limit.limited
      let wait = limit.wait
      for (const again of limit.rounds) {
        if (limited) {
          await workflow.sleep(`Wait out the usage limit ${again}`, wait)
          started = await workflow.do(`Ask again ${again}`, 'startJobScoresTask', ask, {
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
            { retries: 2, retryDelay: '2s' },
          )
          limited = next.limited
          wait = next.wait
        }
      }
      const kept = await workflow.do(
        'Save the scores',
        'saveJobScores',
        { batch: data.batch, task: started },
        { retries: 2, retryDelay: '5s' },
      )
      if (kept.missing) throw new Error('The assistant left out some of the jobs.')
      await workflow.do('Clear the task text', 'clearTextTask', started, {
        retries: 2,
        retryDelay: '5s',
      })
      return kept
    } catch (error) {
      await workflow.do('Settle the failed task', 'clearTextTask', started, {
        retries: 2,
        retryDelay: '5s',
      })
      throw new Error((error as Error).message)
    }
  },
})
