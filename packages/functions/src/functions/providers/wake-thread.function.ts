import { z } from 'zod'
import type { SingletonServices } from '#pikku/function'
import { pikkuSessionlessFunc, pikkuVoidFunc } from '#pikku/function'
import {
  canBeWoken,
  claimWake,
  readBinding,
  recordWake,
  wakeMessage,
} from '../../job-applier/lead-feed.js'
import { isPaused } from '../../job-applier/pause.js'
import { digest, jobApplierPaths } from '../../job-applier/storage.js'
import { hasNews, noteNews, offerNews } from '../../job-applier/thread-news.js'
import { nextRun } from '../../lib/start-once.js'
import { refuseInPreview } from '../../lib/preview.js'
import { appName } from '../../providers/adapters/plugin-files.js'
import { providerFor } from '../../providers/registry.js'

export const WakeInput = z.object({ thread: z.string() })
/** `message` is true where the app itself wakes the thread, and not its plugin. */
export const NewsNoted = z.object({ noted: z.number().int(), message: z.boolean() })
/** `settled`: nothing was left to say. `failed`: the message did not get through. */
export const WakeSent = z.object({ message: z.enum(['left', 'settled', 'failed']) })
export const WakeRead = z.object({ read: z.boolean() })
export const WakeOutput = z.object({ answered: z.boolean() })
export const WakeResult = WakeInput.extend(WakeOutput.shape)

const canMessage = async (kysely: SingletonServices['kysely'], assistant: string) =>
  !!(await providerFor(kysely, 'lead.wake', assistant)).wakeThread

export const wakeWaitingThread = pikkuVoidFunc({
  description: 'Start telling the main thread when the Needs-you list holds something new for it.',
  func: async (
    { kysely, catalogSheets, workflowService, workflowRunService, logger },
    _,
    { rpc },
  ) => {
    const main = await readBinding(kysely)
    if (!main || (await isPaused({ kysely }))) return
    if ((await canMessage(kysely, main.assistant)) && !canBeWoken(main)) return
    const services = { kysely, catalogSheets, workflowService, workflowRunService, logger }
    if (!(await hasNews(services, main.thread))) return
    // One run at a time for a thread. What comes meanwhile is found a minute after it.
    const { runId, start } = await nextRun(
      { kysely, workflowService },
      { workflow: 'wakeMainThread', key: main.thread, again: 'when-finished' },
    )
    try {
      if (start) await rpc.startWorkflow('wakeMainThread', { thread: main.thread }, start)
    } catch (error) {
      if (!(await workflowService?.getRun(runId))) throw error
    }
  },
})

export const noteThreadNews = pikkuSessionlessFunc({
  description:
    'Keep what the main thread is to be told. Its plugin asks for it. Where there is none, the app leaves a message.',
  input: WakeInput,
  output: NewsNoted,
  func: async (
    { kysely, catalogSheets, workflowService, workflowRunService, logger },
    { thread },
  ) => {
    const main = await readBinding(kysely)
    if (main?.thread !== thread) return { noted: 0, message: false }
    const services = { kysely, catalogSheets, workflowService, workflowRunService, logger }
    const noted = await noteNews(services, thread)
    return { noted, message: await canMessage(kysely, main.assistant) }
  },
})

export const sendWake = pikkuSessionlessFunc({
  description:
    'Leave one message in the main thread. It is recorded first and never repeated: what gets lost, the thread’s scheduled check finds.',
  input: WakeInput,
  output: WakeSent,
  func: async (
    { kysely, catalogSheets, workflowService, workflowRunService, logger },
    { thread },
  ) => {
    refuseInPreview()
    const main = await readBinding(kysely)
    if (main?.thread !== thread) return { message: 'settled' as const }
    const services = { kysely, catalogSheets, workflowService, workflowRunService, logger }
    const news = await offerNews(services, thread)
    if (!news || !(await claimWake(kysely, thread))) return { message: 'settled' as const }
    const { wakeThread } = await providerFor(kysely, 'lead.wake', main.assistant)
    const text = wakeMessage(appName(jobApplierPaths().root), news)
    try {
      await wakeThread!(
        thread,
        text,
        `job-applier-${digest([main.cursor, main.wokenMs, news].join()).slice(0, 32)}`,
      )
      return { message: 'left' as const }
    } catch (error) {
      logger.warn('The main thread could not be woken. Its scheduled check goes on.', error)
      return { message: 'failed' as const }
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
