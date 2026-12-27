import { z } from 'zod'
import { ConflictError } from '#pikku/error'
import { pikkuSessionlessFunc } from '#pikku/function'
import { checkTask, clearTask, collectTask, startTask } from '../../providers/registry.js'
import { limitWait } from '../../providers/usage-limit.js'
import {
  StartedTextTask,
  TextCheckInput,
  TextCheckResult,
  TextCheckRun,
  TextTaskProgress,
  UsageLimit,
} from './text-task.schemas.js'

// Every text task has the workflow in `text-task.workflow.ts`. A feature writes its own start
// step, which builds the prompt from IDs, and its own save step. The other two are shared.

export const checkTextTask = pikkuSessionlessFunc({
  description: 'Say where a started text task is, without its prompt or answer.',
  auth: false,
  input: StartedTextTask,
  output: TextTaskProgress,
  func: async ({ kysely }, started) => {
    const task = await checkTask(kysely, started)
    return {
      done: task.state === 'ready' || task.state === 'failed',
      state: task.state,
      code: task.state === 'failed' ? task.error.code : null,
    }
  },
})

// A workflow asks this after each wait for an answer. On a limit it sleeps for `wait` and
// repeats its start step under a new step name, which is a new stable key.
export const checkUsageLimit = pikkuSessionlessFunc({
  description:
    'Say whether a usage limit stopped a task, and how long to wait before asking again.',
  auth: false,
  input: StartedTextTask,
  output: UsageLimit,
  func: async ({ kysely }, started) => limitWait(await checkTask(kysely, started)),
})

export const clearTextTask = pikkuSessionlessFunc({
  description: 'Delete the stored text of a task whose answer is saved.',
  auth: false,
  input: StartedTextTask,
  output: StartedTextTask,
  func: async ({ kysely }, started) => {
    await clearTask(kysely, started)
    return started
  },
})

const Sum = z.object({ sum: z.number() })

export const startTextCheck = pikkuSessionlessFunc({
  description: 'Give a provider one small synthetic task.',
  auth: false,
  input: TextCheckInput,
  output: StartedTextTask,
  func: async ({ kysely }, { provider }, { workflowStep }) => {
    if (!workflowStep) throw new ConflictError('This runs only as a workflow step')
    return startTask(
      kysely,
      {
        // The same on every attempt of this step, so a restart finds the task it started.
        taskId: workflowStep.invocationId,
        runId: workflowStep.runId,
        capability: 'text',
        prompt: 'This is a synthetic check. Reply with JSON whose field `sum` is 19 plus 23.',
        schema: Sum,
        effort: 'medium',
        tools: [],
        deadlineMs: 5 * 60_000,
        signal: new AbortController().signal,
      },
      provider,
    )
  },
})

export const saveTextCheck = pikkuSessionlessFunc({
  description: 'Collect the synthetic answer and keep only whether it was right.',
  auth: false,
  input: StartedTextTask,
  output: TextCheckResult,
  func: async ({ kysely }, started) => ({
    correct: (await collectTask(kysely, started, Sum)).sum === 42,
  }),
})

export const checkTextProvider = pikkuSessionlessFunc({
  description: 'Start a run that checks a provider with one synthetic task.',
  auth: false,
  input: TextCheckInput,
  output: TextCheckRun,
  func: async (_services, data, { rpc }) => rpc.startWorkflow('checkText', data),
})
