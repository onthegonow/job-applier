import { WorkflowApprovalResolvedError } from '@pikku/core/workflow'
import { z } from 'zod'
import { ConflictError, MissingServiceError } from '#pikku/error'
import { pikkuSessionlessFunc } from '#pikku/function'
import { askAgain, browserReady, noteStop } from '../../job-applier/use-browser.js'
import { hasEnded } from '../../lib/start-once.js'
import { checkTask, clearTask, collectTask, startTask } from '../../providers/registry.js'
import { taskQueue } from '../../providers/task-queue.js'
import { limitWait } from '../../providers/usage-limit.js'
import { taskEnded } from '../../wirings/text-task.workflow.js'
import {
  BrowserReady,
  StartedTextTask,
  TextCheckInput,
  TextCheckResult,
  TextCheckRun,
  TextTaskBackup,
  TextTaskProgress,
  UsageLimit,
  WaitedTextTask,
} from '../../schemas/assistant/text-task.schemas.js'

// Every text task has the workflow in `text-task.workflow.ts`. A feature writes its own start
// step, which builds the prompt from IDs, and its own save step. The other two are shared.

async function progress(
  kysely: Parameters<typeof checkTask>[0],
  started: z.infer<typeof StartedTextTask>,
) {
  const task = await checkTask(kysely, started)
  return {
    done: task.state === 'ready' || task.state === 'failed',
    state: task.state,
    code: task.state === 'failed' ? task.error.code : null,
    browser: (await taskQueue(kysely).peek(started.taskId))?.browser ?? null,
  }
}

export const checkTextTask = pikkuSessionlessFunc({
  description: 'Say where a started text task is, without its prompt or answer.',
  auth: false,
  input: StartedTextTask,
  output: TextTaskProgress,
  func: async ({ kysely }, started) => progress(kysely, started),
})

/** Long, because a desktop assistant may be closed or busy. */
export const longestWait = '12h'

export const watchTextTask = pikkuSessionlessFunc({
  description: 'Ask to be told when a started text task ends, then say where it is.',
  auth: false,
  input: WaitedTextTask,
  output: TextTaskProgress,
  func: async (
    { kysely, workflowService },
    { within = longestWait, ...task },
    { workflowStep, rpc },
  ) => {
    if (!workflowStep) throw new ConflictError('This runs only as a workflow step')
    const { runId } = workflowStep
    // Asked first, so a task that ends after the look still tells this run.
    await taskQueue(kysely).watch(task.taskId, runId)
    const now = await progress(kysely, task)
    if (now.done) return now
    // The same on every attempt of this step, so there is one backup.
    const backup = { runId: runId + '~backup', startNode: undefined }
    try {
      await rpc.startWorkflow('backUpTextTask', { task, runId, within }, backup)
    } catch (error) {
      if (!(await workflowService?.getRun(backup.runId))) throw error
    }
    return now
  },
})

export const releaseTextTaskWait = pikkuSessionlessFunc({
  description: 'Let a run that still waits for a text task go on.',
  auth: false,
  input: TextTaskBackup,
  output: StartedTextTask,
  func: async ({ workflowService }, { task, runId }) => {
    if (!workflowService) throw new MissingServiceError('workflowService is required')
    const run = await workflowService.getRun(runId)
    if (!run || hasEnded(run.status)) return task
    try {
      await workflowService.approveStep(runId, taskEnded, { ended: true })
    } catch (error) {
      if (!(error instanceof WorkflowApprovalResolvedError)) throw error
      // It was answered, but the app died before the run went on.
      await workflowService.resumeWorkflow(runId)
    }
    return task
  },
})

// Browser work that found no signed-in browser. The wait below in `text-task.workflow.ts` uses these.
export const tellAboutBrowser = pikkuSessionlessFunc({
  description: 'Say once what stopped browser work, which browser goes on, and what to do.',
  auth: false,
  input: StartedTextTask,
  output: StartedTextTask,
  func: async ({ kysely }, started) => {
    await noteStop(kysely, started.taskId)
    return started
  },
})
export const checkBrowserReady = pikkuSessionlessFunc({
  description: 'Say whether a browser that is signed in and free can do a task that waits for one.',
  auth: false,
  input: StartedTextTask,
  output: BrowserReady,
  func: async ({ kysely, catalogSheets, backgroundBrowser }, { taskId }) =>
    browserReady({ kysely, catalogSheets, backgroundBrowser }, taskId),
})
export const askInReadyBrowser = pikkuSessionlessFunc({
  description: 'Ask a task again in the browser that can do it. Nothing was started before.',
  auth: false,
  input: StartedTextTask,
  output: StartedTextTask,
  func: async ({ kysely, catalogSheets, backgroundBrowser, content, logger }, started) => {
    await askAgain({ kysely, catalogSheets, backgroundBrowser, content, logger }, started.taskId)
    return started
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
