import { pikkuWorkflowFunc } from '#pikku/workflow'
import {
  JobBatchInput,
  JobScoresSaved,
  JobScoringStarted,
  SearchPrioritiesInput,
} from '../job-applier/search-priorities.schemas.js'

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
      retries: 10,
      retryDelay: '1s',
    })
    try {
      await workflow.do('Wait for the scores', 'waitForTextTask', started, {
        retries: 2,
        retryDelay: '2s',
        compensate: false,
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
            retries: 10,
            retryDelay: '1s',
          })
          await workflow.do(`Wait for the scores again ${again}`, 'waitForTextTask', started, {
            retries: 2,
            retryDelay: '2s',
            compensate: false,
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

// Each save of what the person looks for starts this or finds it waiting. It scores by what is saved
// when they have stopped, so a change during the wait is one more wait and never a second round.
export const scoreChangedSearch = pikkuWorkflowFunc({
  description: 'Score the open jobs again after the person changed what they look for.',
  auth: false,
  input: SearchPrioritiesInput,
  output: JobScoringStarted,
  func: async (_services, _data, { workflow }) => {
    const first = await workflow.do('See what they look for', 'readSearchMark', {}, { retries: 2 })
    let mark = first.mark
    let settled = false
    for (const round of first.rounds) {
      if (!settled) {
        await workflow.sleep(`Let their changes settle ${round}`, '30s')
        const now = await workflow.do(
          `See whether it changed ${round}`,
          'readSearchMark',
          {},
          {
            retries: 2,
          },
        )
        settled = now.mark === mark
        mark = now.mark
      }
    }
    const started = await workflow.do(
      'Score the jobs again',
      'startJobScoring',
      { again: true },
      { retries: 2, retryDelay: '2s' },
    )
    // A change that came during that step found this run, and started none.
    const last = await workflow.do('Look for a later change', 'readSearchMark', {}, { retries: 2 })
    if (last.mark !== mark) {
      await workflow.sleep('Let the later change settle', '30s')
      await workflow.do(
        'Score the jobs once more',
        'startJobScoring',
        { again: true },
        { retries: 2, retryDelay: '2s' },
      )
    }
    return started
  },
})
