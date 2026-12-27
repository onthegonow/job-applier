import { z } from 'zod'
import { pikkuSessionlessFunc, pikkuVoidFunc } from '#pikku/function'
import { claimWake, readBinding, recordWake, wakeMessage } from '../../job-applier/lead-feed.js'
import { nextRun } from '../../lib/start-once.js'
import { refuseInPreview } from '../../lib/preview.js'
import { whatWaits } from '../../providers/main-thread.js'
import { providerFor } from '../../providers/registry.js'

export const WakeInput = z.object({
  thread: z.string(),
  /** The newest update the message is about. */
  sequence: z.number().int(),
})
/** False when the message did not get through. */
export const WakeSent = z.object({ left: z.boolean() })
export const WakeRead = z.object({ read: z.boolean() })
export const WakeOutput = z.object({ answered: z.boolean() })
export const WakeResult = WakeInput.extend(WakeOutput.shape)

export const wakeWaitingThread = pikkuVoidFunc({
  description: 'Start a wake when something is new for a main thread that the app can wake.',
  func: async ({ kysely, workflowService }, _, { rpc }) => {
    const main = await readBinding(kysely)
    if (!main) return
    // Where the assistant's own plugin listens, it asks the app the same question.
    if (!(await providerFor(kysely, 'lead.wake', main.assistant)).wakeThread) return
    const { updates, newest: sequence } = await whatWaits(kysely, main)
    if (!updates || !sequence) return
    const { thread, cursor } = main
    const { runId, start } = await nextRun(
      { kysely, workflowService },
      { workflow: 'wakeMainThread', key: [cursor, thread, sequence].join(':'), again: 'never' },
    )
    try {
      if (start) await rpc.startWorkflow('wakeMainThread', { thread, sequence }, start)
    } catch (error) {
      if (!(await workflowService?.getRun(runId))) throw error
    }
  },
})

export const sendWake = pikkuSessionlessFunc({
  description:
    'Leave one message in the main thread. It is recorded first and never repeated: what gets lost, the thread’s scheduled check finds.',
  input: WakeInput,
  output: WakeSent,
  func: async ({ kysely, logger }, { thread, sequence }) => {
    refuseInPreview()
    const main = await claimWake(kysely, thread, sequence)
    // An earlier try stopped half-way. Whether its message arrived shows when the thread checks.
    if (!main) return { left: true }
    const { wakeThread } = await providerFor(kysely, 'lead.wake', main.assistant)
    try {
      await wakeThread!(thread, wakeMessage, `job-applier-${main.cursor}-${sequence}`)
      return { left: true }
    } catch (error) {
      logger.warn('The main thread could not be woken. Its scheduled check goes on.', error)
      return { left: false }
    }
  },
})

export const checkWake = pikkuSessionlessFunc({
  description: 'Say whether the main thread read its updates since the message.',
  input: WakeInput,
  output: WakeRead,
  func: async ({ kysely }, { thread }) => {
    const main = await readBinding(kysely)
    // Another thread was chosen, so there is nothing left to wait for.
    if (main?.thread !== thread) return { read: true }
    return { read: (main.polledMs ?? 0) > (main.wokenMs ?? 0) }
  },
})

export const settleWake = pikkuSessionlessFunc({
  description: 'Record whether messages wake the main thread or only its scheduled check does.',
  input: WakeResult,
  output: WakeOutput,
  func: async ({ kysely }, { thread, answered }) => {
    await recordWake(kysely, thread, answered ? 'message' : 'check')
    return { answered }
  },
})
