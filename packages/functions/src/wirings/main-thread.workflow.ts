import { wireScheduler } from '#pikku/scheduler'
import { pikkuWorkflowFunc } from '#pikku/workflow'
import {
  WakeInput,
  WakeOutput,
  wakeWaitingThread,
} from '../functions/providers/wake-thread.function.js'

export const wakeMainThread = pikkuWorkflowFunc({
  description: 'Tell the main thread that something is new, once for each time something is.',
  auth: false,
  input: WakeInput,
  output: WakeOutput,
  func: async (_services, data, { workflow }) => {
    let answered = false
    const sent = await workflow.do('Leave the message', 'sendWake', data, { retries: 0 })
    if (sent.left) {
      // Shorter than the thread's own check, so a check in this time was most likely the message.
      const wait = await workflow.waitFor('Wait for the thread to read it', {
        check: 'checkWake',
        input: data,
        until: (r) => r.read,
        every: '15s',
        timeout: '5min',
      })
      answered = !wait.timedOut
    }
    const result = await workflow.do(
      'Record what wakes it',
      'settleWake',
      { thread: data.thread, sequence: data.sequence, answered },
      { retries: 2, retryDelay: '2s' },
    )
    return result
  },
})

wireScheduler({ name: 'wakeWaitingThread', schedule: '* * * * *', func: wakeWaitingThread })
