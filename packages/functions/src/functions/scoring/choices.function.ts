import { ConflictError } from '#pikku/error'
import { pikkuSessionlessFunc, pikkuVoidFunc } from '#pikku/function'
import { updateTotals } from '../../job-applier/search-priorities.js'
import { previewMode } from '../../lib/preview.js'
import { nextRun } from '../../lib/start-once.js'
import { collectTask, startTask } from '../../providers/registry.js'
import { automationRefusal } from '../../providers/settings.js'
import { StartedTextTask } from '../../schemas/assistant/text-task.schemas.js'
import { isSentence } from '../../scoring/sentences.js'
import {
  choiceMark,
  choicesWork,
  correctChoice as correct,
  markOf,
  readingPrompt,
  readingsToStart,
  readingWork,
  saveReading,
} from '../../scoring/readings.js'
import {
  ChangedRule,
  ChoiceCorrected,
  ChoiceMark,
  ChoicesInput,
  CorrectChoiceInput,
  ReadingAnswer,
  ReadingSaved,
  ReadingsStarted,
  SaveReadingInput,
  StartReadingInput,
  StartReadingsInput,
} from '../../scoring/choices.schemas.js'

export const correctChoice = pikkuSessionlessFunc({
  description:
    'Take back what was learned from a starred job, or learn from it again with the reason the person gives.',
  auth: false,
  input: CorrectChoiceInput,
  output: ChoiceCorrected,
  func: async ({ kysely }, input, { rpc }) => {
    const saved = await correct(kysely, input)
    if (saved.state === 'waiting') await rpc.invoke('learnFromChoicesSoon')
    return saved
  },
})

export const learnFromChoicesSoon = pikkuVoidFunc({
  description:
    'Read why the person starred a job or found it not a fit, once they have stopped choosing. Many choices start one run.',
  auth: false,
  func: async ({ kysely, workflowService, logger }, _data, { rpc }) => {
    if (!workflowService || previewMode() || automationRefusal()) return
    try {
      if (!(await choiceMark(kysely)).mark) return
      const next = await nextRun({ kysely, workflowService }, choicesWork)
      if (next.start)
        await rpc.startWorkflow('learnFromChoices', {}, next.start).catch(async (error) => {
          if (!(await workflowService.getRun(next.runId))) throw error
        })
    } catch (error) {
      // Their choice is saved, and that is what they asked for.
      logger.warn('The choices will be read on the next check.', error)
    }
  },
})

export const scoreBySentences = pikkuSessionlessFunc({
  description:
    'Bring the scores up to date after a sentence learned from the person’s choices was switched, reworded or deleted. What was judged before is not asked again.',
  auth: false,
  input: ChangedRule,
  func: async ({ kysely }, { ruleId }, { rpc }) => {
    // Every other rule is about the wording of a résumé or a message.
    if (ruleId && !(await isSentence(kysely, ruleId))) return
    await kysely.transaction().execute((tx) => updateTotals(tx, 'choice'))
    await rpc.invoke('scoreAfterChanges')
  },
})

export const readChoiceMark = pikkuSessionlessFunc({
  description: 'Read a mark that is another one after each new star or correction.',
  auth: false,
  readonly: true,
  input: ChoicesInput,
  output: ChoiceMark,
  func: async ({ kysely }) => choiceMark(kysely),
})

export const startChoiceReadings = pikkuSessionlessFunc({
  description: 'Start reading the choices that wait. The hourly check finds what a crash left out.',
  auth: false,
  input: StartReadingsInput,
  output: ReadingsStarted,
  func: async ({ kysely, workflowService }, { again }, { rpc }) => {
    if (!workflowService || previewMode() || automationRefusal()) return { started: 0 }
    let started = 0
    for (const choice of await readingsToStart(kysely)) {
      const next = await nextRun(
        { kysely, workflowService },
        { ...readingWork(choice), again: again ? 'when-finished' : 'never' },
      )
      if (!next.start) continue
      try {
        await rpc.startWorkflow(
          'readChoice',
          { choiceId: choice.choiceId, mark: markOf(choice) },
          next.start,
        )
        started++
      } catch (error) {
        if (!(await workflowService.getRun(next.runId))) throw error
      }
    }
    return { started }
  },
})

// The steps of `choices.workflow.ts`. They carry the number of the choice and never a word about
// the job. That is only in the task's prompt, which is deleted once the reading is saved.

export const startChoiceTask = pikkuSessionlessFunc({
  description:
    'Ask the assistant why the person chose a job that scored lower, or not one that scored well.',
  auth: false,
  input: StartReadingInput,
  output: StartedTextTask,
  func: async ({ kysely }, { provider, ...key }, { workflowStep }) => {
    if (!workflowStep) throw new ConflictError('This runs only as a workflow step')
    const prompt = await readingPrompt(kysely, key)
    if (!prompt) throw new ConflictError('This choice no longer waits to be read.')
    return startTask(
      kysely,
      {
        // The same on every attempt of this step, so a restart finds the task it started.
        taskId: workflowStep.invocationId,
        runId: workflowStep.runId,
        capability: 'text',
        prompt,
        schema: ReadingAnswer,
        effort: 'medium',
        tools: [],
        deadlineMs: 10 * 60_000,
        signal: new AbortController().signal,
      },
      provider,
    )
  },
})

export const saveChoiceReading = pikkuSessionlessFunc({
  description: 'Keep why a job was chosen, and the sentences about the scores that it teaches.',
  auth: false,
  input: SaveReadingInput,
  output: ReadingSaved,
  func: async ({ kysely }, { task, ...key }) =>
    saveReading(
      kysely,
      { ...key, taskId: task.taskId },
      await collectTask(kysely, task, ReadingAnswer),
    ),
})
