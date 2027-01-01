import { pikkuWorkflowFunc } from '#pikku/workflow'
import { SearchIdeasInput, SearchIdeasResult } from '../job-applier/search-ideas.schemas.js'

// The shape in `text-task.workflow.ts`. The ideas then wait on their row, not in this run: the
// person may take them, change them or describe something else, and may never answer at all.
export const suggestSearch = pikkuWorkflowFunc({
  description: 'Suggest what to search for from the main résumé. Nothing is searched for.',
  auth: false,
  input: SearchIdeasInput,
  output: SearchIdeasResult,
  func: async (_services, data, { workflow }) => {
    const opened = await workflow.do(
      'Open the résumé',
      'openMainResume',
      {},
      { retries: 2, retryDelay: '2s' },
    )
    if (!opened.readable) return { outcome: 'no_text' as const }
    const chosen = await workflow.do('Choose the assistant', 'pickTextProvider', {}, { retries: 0 })
    const ask = { fileKey: data.fileKey, provider: chosen.provider }
    let started = await workflow.do('Ask for ideas', 'startSearchIdeasTask', ask, {
      retries: 10,
      retryDelay: '1s',
    })
    try {
      await workflow.do('Wait for the ideas', 'waitForTextTask', started, {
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
          started = await workflow.do(`Ask again ${again}`, 'startSearchIdeasTask', ask, {
            retries: 10,
            retryDelay: '1s',
          })
          await workflow.do(`Wait for the ideas again ${again}`, 'waitForTextTask', started, {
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
        'Save the ideas',
        'saveSearchIdeas',
        { fileKey: data.fileKey, task: started },
        { retries: 2, retryDelay: '5s' },
      )
      await workflow.do('Clear the task text', 'clearTextTask', started, {
        retries: 2,
        retryDelay: '5s',
      })
      if (!kept.saved) return { outcome: 'replaced' as const }
      return { outcome: 'saved' as const }
    } catch (error) {
      await workflow.do('Settle the failed task', 'clearTextTask', started, {
        retries: 2,
        retryDelay: '5s',
      })
      throw new Error((error as Error).message)
    }
  },
})
