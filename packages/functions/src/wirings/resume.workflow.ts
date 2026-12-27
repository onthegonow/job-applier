import { pikkuWorkflowFunc } from '#pikku/workflow'
import {
  ReadingRevision,
  ResumeDecision,
  ResumeReadingResult,
} from '../job-applier/resume-reading.schemas.js'

// The shape in `text-task.workflow.ts`, then the person's yes. Steps carry a revision and counts,
// so no word of the résumé is in the run's history.
export const prepareMainResume = pikkuWorkflowFunc({
  description: 'Turn the saved main résumé into its editable form, once the person approves it.',
  auth: false,
  input: ReadingRevision,
  output: ResumeReadingResult,
  func: async (_services, data, { workflow }) => {
    const opened = await workflow.do(
      'Open the résumé',
      'openMainResume',
      {},
      { retries: 2, retryDelay: '2s' },
    )
    if (!opened.readable) return { outcome: 'no_text' as const }
    const chosen = await workflow.do('Choose the assistant', 'pickTextProvider', {}, { retries: 0 })
    const ask = { revision: data.revision, provider: chosen.provider }
    let started = await workflow.do('Ask for the parts', 'startResumeReadingTask', ask, {
      retries: 2,
      retryDelay: '5s',
    })
    try {
      // Most answers come while the person is in the chat, so the first minutes are looked at closely.
      const soon = await workflow.waitFor('Wait a few minutes for the reading', {
        check: 'checkTextTask',
        input: started,
        until: (task) => task.done,
        every: '3s',
        timeout: '5min',
      })
      if (soon.timedOut)
        await workflow.waitFor('Wait for the reading', {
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
          started = await workflow.do(`Ask again ${again}`, 'startResumeReadingTask', ask, {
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
            { retries: 2, retryDelay: '2s' },
          )
          limited = next.limited
          wait = next.wait
        }
      }
      const saved = await workflow.do(
        'Check the reading and save',
        'saveResumeReading',
        { revision: data.revision, task: started },
        { retries: 2, retryDelay: '5s' },
      )
      await workflow.do('Clear the task text', 'clearTextTask', started, {
        retries: 2,
        retryDelay: '5s',
      })
      if (!saved.review) return { outcome: 'replaced' as const }
    } catch (error) {
      await workflow.do('Settle the failed task', 'clearTextTask', started, {
        retries: 2,
        retryDelay: '5s',
      })
      throw new Error((error as Error).message)
    }

    // No expiry is given, so it waits for the person as long as they need.
    const decision = await workflow.approval('Review the main résumé', {
      schema: ResumeDecision,
      approvers: 'any',
    })
    if (decision.status === 'expired' || !decision.data.approve)
      return { outcome: 'declined' as const }
    return await workflow.do(
      'Use the approved résumé',
      'useApprovedResume',
      { revision: data.revision },
      { retries: 2, retryDelay: '2s' },
    )
  },
})
