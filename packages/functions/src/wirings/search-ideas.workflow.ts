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
      retries: 2,
      retryDelay: '5s',
    })
    try {
      // Most answers come while the person is in the chat, so the first minutes are looked at closely.
      const soon = await workflow.waitFor('Wait a few minutes for the ideas', {
        check: 'checkTextTask',
        input: started,
        until: (task) => task.done,
        every: '3s',
        timeout: '5min',
      })
      if (soon.timedOut)
        await workflow.waitFor('Wait for the ideas', {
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
          started = await workflow.do(`Ask again ${again}`, 'startSearchIdeasTask', ask, {
            retries: 2,
            retryDelay: '5s',
          })
          await workflow.waitFor(`Wait for the ideas again ${again}`, {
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
