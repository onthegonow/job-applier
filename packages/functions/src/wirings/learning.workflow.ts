import { pikkuWorkflowFunc } from '#pikku/workflow'
import {
  LinesOfJob,
  LinesSaved,
  MessagesSorted,
  NoInput,
  SuggestedRules,
  SuggestRulesInput,
} from '../learning/learning.schemas.js'

// The shape in `text-task.workflow.ts`: start, wait, save, clear. Steps carry IDs and counts. Every
// rule it stores is switched off. What is approved meanwhile waits for the next run.
export const suggestRules = pikkuWorkflowFunc({
  description:
    'Suggest rules from the decisions on one main résumé, or from the approved messages to one kind of person.',
  auth: false,
  input: SuggestRulesInput,
  output: SuggestedRules,
  func: async (_services, data, { workflow }) => {
    const evidence = await workflow.do('Choose the decisions', 'chooseRuleEvidence', data, {
      retries: 2,
      retryDelay: '5s',
    })
    if (!evidence.ready) {
      return { suggested: 0, refused: 0, mark: evidence.mark }
    }
    const started = await workflow.do(
      'Ask for rules',
      'startRuleTask',
      { resume: data.resume, personGroup: data.personGroup, upTo: evidence.upTo },
      { retries: 10, retryDelay: '1s' },
    )
    try {
      await workflow.do('Wait for the rules', 'waitForTextTask', started, {
        retries: 2,
        retryDelay: '2s',
        compensate: false,
      })
      // Throws the task's own reason, or a timeout when it is still open.
      const result = await workflow.do(
        'Save the suggestions',
        'saveRuleSuggestions',
        {
          taskId: started.taskId,
          provider: started.provider,
          resume: data.resume,
          personGroup: data.personGroup,
          upTo: evidence.upTo,
        },
        { retries: 2, retryDelay: '5s' },
      )
      await workflow.do('Clear the task text', 'clearTextTask', started, {
        retries: 2,
        retryDelay: '5s',
      })
      return { suggested: result.suggested, refused: result.refused, mark: evidence.mark }
    } catch (error) {
      await workflow.do('Settle the failed task', 'clearTextTask', started, {
        retries: 2,
        retryDelay: '5s',
      })
      throw new Error((error as Error).message)
    }
  },
})

// Edits save themselves while the person types, so a line counts only after 30 seconds without one.
export const keepApprovedLines = pikkuWorkflowFunc({
  description: 'Keep the résumé lines the person approved, with the requirements each one meets.',
  auth: false,
  input: LinesOfJob,
  output: LinesSaved,
  func: async (_services, data, { workflow }) => {
    const first = await workflow.do('See the last edit', 'readLineMark', data, { retries: 2 })
    let mark = first.mark
    let saved = false
    for (const round of first.rounds) {
      if (!saved) {
        await workflow.sleep(`Let the edits settle ${round}`, '30s')
        const now = await workflow.do(
          `Save the lines ${round}`,
          'saveApprovedLines',
          { jobId: data.jobId, mark },
          { retries: 2, retryDelay: '5s' },
        )
        saved = now.saved
        mark = now.mark
      }
    }
    // An edit that came during that step found this run, and started none.
    const last = await workflow.do('Look for a later edit', 'readLineMark', data, { retries: 2 })
    if (last.mark !== mark) {
      await workflow.sleep('Let the later edit settle', '30s')
      const later = await workflow.do(
        'Save the lines once more',
        'saveApprovedLines',
        { jobId: data.jobId, mark: last.mark },
        { retries: 2, retryDelay: '5s' },
      )
      saved = later.saved
      mark = later.mark
    }
    return { mark, saved }
  },
})

// The shape in `text-task.workflow.ts` again. It sorts whatever is unsorted when it starts, so a
// message that is taken in meanwhile waits for the next run, which every take-in asks for.
export const sortApprovedMessages = pikkuWorkflowFunc({
  description:
    'Sort the messages the person approved by the kind of person and the kind of role, and mark what is true of one person only.',
  auth: false,
  input: NoInput,
  output: MessagesSorted,
  func: async (_services, _data, { workflow }) => {
    const asked = await workflow.do('Ask how to sort them', 'startMessageSort', null, {
      retries: 10,
      retryDelay: '1s',
    })
    let sorted = 0
    if (asked.task) {
      try {
        await workflow.do('Wait for the sorting', 'waitForTextTask', asked.task, {
          retries: 2,
          retryDelay: '2s',
          compensate: false,
        })
        const saved = await workflow.do(
          'Save the sorting',
          'saveMessageSort',
          { task: asked.task },
          { retries: 2, retryDelay: '5s' },
        )
        sorted = saved.sorted
        await workflow.do('Clear the task text', 'clearTextTask', asked.task, {
          retries: 2,
          retryDelay: '5s',
        })
      } catch (error) {
        await workflow.do('Settle the failed task', 'clearTextTask', asked.task, {
          retries: 2,
          retryDelay: '5s',
        })
        throw new Error((error as Error).message)
      }
    }
    return { sorted }
  },
})
