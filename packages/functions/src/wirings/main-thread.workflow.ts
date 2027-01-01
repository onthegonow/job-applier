import { pikkuWorkflowFunc } from '#pikku/workflow'
import { WakeInput, WakeOutput } from '../functions/providers/wake-thread.function.js'

export const wakeMainThread = pikkuWorkflowFunc({
  description:
    'Tell the main thread what the person should hear, each thing once. It starts no work and approves nothing.',
  auth: false,
  input: WakeInput,
  output: WakeOutput,
  func: async (_services, { thread }, { workflow }) => {
    const news = await workflow.do(
      'Note what is new',
      'noteThreadNews',
      { thread },
      { retries: 2, retryDelay: '2s' },
    )
    // A plugin asks the app by itself and finds the news there.
    if (!news.message) return { answered: false }
    const sent = await workflow.do('Leave the message', 'sendWake', { thread }, { retries: 0 })
    if (sent.message === 'settled') return { answered: false }
    let answered = false
    if (sent.message === 'left') {
      // Shorter than the thread's own check, so a check in this time was most likely the message.
      const wait = await workflow.waitFor('Wait for the thread to read it', {
        check: 'checkWake',
        input: { thread },
        until: (r) => r.read,
        every: '15s',
        timeout: '5min',
      })
      answered = !wait.timedOut
    }
    const result = await workflow.do(
      'Record what wakes it',
      'settleWake',
      { thread, answered },
      { retries: 2, retryDelay: '2s' },
    )
    return result
  },
})
