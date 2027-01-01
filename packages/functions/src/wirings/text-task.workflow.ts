import { pikkuWorkflowFunc } from '#pikku/workflow'
import {
  StartedTextTask,
  TaskEnded,
  TextTaskBackup,
  TextCheckInput,
  TextCheckResult,
  TextTaskProgress,
  WaitedTextTask,
} from '../schemas/assistant/text-task.schemas.js'

/** The gate that `tellWaiters` answers, or else the backup. No person does, and it is on no list. */
export const taskEnded = 'The task ended'

// The one wait of every workflow with a text task. It ends as soon as the task does, because
// whatever ends a task answers this gate. Its first step also starts the backup below.
// Call it with `compensate: false`, or a run that fails later ends as compensated, not failed.
export const waitForTextTask = pikkuWorkflowFunc({
  description: 'Wait until a text task ends, or until it has taken too long.',
  auth: false,
  input: WaitedTextTask,
  output: TextTaskProgress,
  func: async (_services, data, { workflow }) => {
    let task = await workflow.do('Watch the task', 'watchTextTask', data, {
      retries: 2,
      retryDelay: '2s',
    })
    if (!task.done) {
      await workflow.approval(taskEnded, { schema: TaskEnded, approvers: 'any' })
      task = await workflow.do('Look at the task', 'checkTextTask', data, {
        retries: 2,
        retryDelay: '2s',
      })
    }
    // Browser work whose browser is signed out or did not start, before anything was begun. It goes
    // on in the other one, or waits for the person to sign in to either.
    if (task.code === 'no_browser') {
      const started = { taskId: data.taskId, provider: data.provider }
      await workflow.do('Say which browser goes on', 'tellAboutBrowser', started, {
        retries: 2,
        retryDelay: '2s',
      })
      const browser = await workflow.waitFor('Wait for a browser that is signed in', {
        check: 'checkBrowserReady',
        input: started,
        until: (r) => r.ready,
        every: '30s',
        timeout: '24h',
      })
      if (!browser.timedOut) {
        if (browser.result.once)
          await workflow.do('Do it in that browser', 'askInReadyBrowser', started, { retries: 0 })
        else
          await workflow.do('Read in that browser', 'askInReadyBrowser', started, {
            retries: 2,
            retryDelay: '2s',
          })
        task = await workflow.do('Wait for that browser', 'waitForTextTask', data, {
          retries: 2,
          retryDelay: '2s',
          compensate: false,
        })
      }
    }
    return task
  },
})

// Answers the gate when nothing else did: the app died in between, or nobody finished the task.
// The gate has no `expiry` for this, because Pikku loses that timer when the app restarts.
export const backUpTextTask = pikkuWorkflowFunc({
  description: 'Let a run go on whose text task ended or took too long, if it still waits.',
  auth: false,
  input: TextTaskBackup,
  output: StartedTextTask,
  func: async (_services, data, { workflow }) => {
    await workflow.waitFor('Look at the task', {
      check: 'checkTextTask',
      input: data.task,
      until: (task) => task.done,
      every: '30s',
      timeout: data.within,
    })
    await workflow.do('Let the run go on', 'releaseTextTaskWait', data, {
      retries: 2,
      retryDelay: '5s',
    })
    return data.task
  },
})

// The shape of every text task, whichever provider does it: start, wait, save, clear. A
// provider that answers at once is ready on the first look.
export const checkText = pikkuWorkflowFunc({
  description: 'Check a text provider with one synthetic task.',
  auth: false,
  input: TextCheckInput,
  output: TextCheckResult,
  func: async (_services, data, { workflow }) => {
    const started = await workflow.do('Start the task', 'startTextCheck', data, {
      retries: 10,
      retryDelay: '1s',
    })
    try {
      await workflow.do('Wait for the answer', 'waitForTextTask', started, {
        retries: 2,
        retryDelay: '2s',
        compensate: false,
      })
      // Throws the task's own reason, or a timeout when it is still open.
      const result = await workflow.do('Save the answer', 'saveTextCheck', started, {
        retries: 2,
        retryDelay: '5s',
      })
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
