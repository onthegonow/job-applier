import { pikkuWorkflowFunc } from '#pikku/workflow'
import { SuggestedRules, SuggestRulesInput } from '../learning/learning.schemas.js'

// The shape in `text-task.workflow.ts`: start, wait, save, clear. Steps carry IDs and counts. The
// person starts it, and every rule it stores is switched off.
export const suggestRules = pikkuWorkflowFunc({
  description: 'Suggest résumé rules from the decisions recorded for one main résumé.',
  auth: false,
  input: SuggestRulesInput,
  output: SuggestedRules,
  func: async (_services, data, { workflow }) => {
    const evidence = await workflow.do('Choose the decisions', 'chooseRuleEvidence', data, {
      retries: 2,
      retryDelay: '5s',
    })
    if (!evidence.ready) {
      return { suggested: 0, refused: 0 }
    }
    const started = await workflow.do(
      'Ask for rules',
      'startRuleTask',
      { resume: data.resume, upTo: evidence.upTo },
      { retries: 2, retryDelay: '5s' },
    )
    try {
      await workflow.waitFor('Wait for the rules', {
        check: 'checkTextTask',
        input: started,
        until: (task) => task.done,
        every: '30s',
        timeout: '12h',
      })
      // Throws the task's own reason, or a timeout when it is still open.
      const result = await workflow.do(
        'Save the suggestions',
        'saveRuleSuggestions',
        {
          taskId: started.taskId,
          provider: started.provider,
          resume: data.resume,
          upTo: evidence.upTo,
        },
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
