import { pikkuWorkflowFunc } from '#pikku/workflow'
import {
  ChoiceKey,
  ChoicesInput,
  ReadingSaved,
  ReadingsStarted,
} from '../scoring/choices.schemas.js'

// The shape of `scoreChangedSearch`: a star starts this or finds it waiting, so one that is taken
// off again at once was never read.
export const learnFromChoices = pikkuWorkflowFunc({
  description: 'Read the jobs the person starred, once they have stopped choosing.',
  auth: false,
  input: ChoicesInput,
  output: ReadingsStarted,
  func: async (_services, _data, { workflow }) => {
    const first = await workflow.do('See what was chosen', 'readChoiceMark', {}, { retries: 2 })
    let mark = first.mark
    let settled = false
    for (const round of first.rounds) {
      if (!settled) {
        await workflow.sleep(`Let the choices settle ${round}`, '30s')
        const now = await workflow.do(
          `See whether more was chosen ${round}`,
          'readChoiceMark',
          {},
          { retries: 2 },
        )
        settled = now.mark === mark
        mark = now.mark
      }
    }
    const started = await workflow.do(
      'Read the choices',
      'startChoiceReadings',
      { again: true },
      { retries: 2, retryDelay: '2s' },
    )
    // A choice that came during that step found this run, and started none.
    const last = await workflow.do('Look for a later choice', 'readChoiceMark', {}, { retries: 2 })
    if (last.mark !== mark) {
      await workflow.sleep('Let the later choice settle', '30s')
      await workflow.do(
        'Read the later choice',
        'startChoiceReadings',
        { again: true },
        { retries: 2, retryDelay: '2s' },
      )
    }
    return started
  },
})

// The shape in `text-task.workflow.ts`. One run for each choice, so one that fails shows there.
export const readChoice = pikkuWorkflowFunc({
  description: 'Work out why the person chose one job, and score the others by what it teaches.',
  auth: false,
  input: ChoiceKey,
  output: ReadingSaved,
  func: async (_services, data, { workflow }) => {
    const chosen = await workflow.do('Choose the assistant', 'pickTextProvider', {}, { retries: 0 })
    const started = await workflow.do(
      'Ask why it was chosen',
      'startChoiceTask',
      { choiceId: data.choiceId, mark: data.mark, provider: chosen.provider },
      { retries: 10, retryDelay: '1s' },
    )
    try {
      await workflow.do('Wait for the reading', 'waitForTextTask', started, {
        retries: 2,
        retryDelay: '2s',
        compensate: false,
      })
      const saved = await workflow.do(
        'Save the reading',
        'saveChoiceReading',
        { choiceId: data.choiceId, mark: data.mark, task: started },
        { retries: 2, retryDelay: '5s' },
      )
      await workflow.do('Clear the task text', 'clearTextTask', started, {
        retries: 2,
        retryDelay: '5s',
      })
      await workflow.do(
        'Score the jobs it is about',
        'startJobScoring',
        { again: true },
        { retries: 2, retryDelay: '2s' },
      )
      return saved
    } catch (error) {
      await workflow.do('Settle the failed task', 'clearTextTask', started, {
        retries: 2,
        retryDelay: '5s',
      })
      throw new Error((error as Error).message)
    }
  },
})
