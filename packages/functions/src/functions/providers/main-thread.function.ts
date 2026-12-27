import { z } from 'zod'
import { ConflictError, ForbiddenError } from '#pikku/error'
import { pikkuSessionlessFunc } from '#pikku/function'
import {
  bindThread,
  heartbeatMinutes,
  heartbeatPrompt,
  isThread,
  readBinding,
  releaseThread,
  type Binding,
} from '../../job-applier/lead-feed.js'
import { assistantById } from '../../providers/detect.js'
import { mainThreadOf, onOldPlugin } from '../../providers/main-thread.js'
import { readSettings } from '../../providers/settings.js'
import { taskQueue } from '../../providers/task-queue.js'
import { MainThreadView } from './provider.schemas.js'

/**
 * Who calls, as the assistant's own program tells its tools server. The model that asks for a tool
 * cannot write any of it, and no tool takes a thread as input.
 */
export const Caller = z.object({
  assistant: z.string().max(50),
  thread: z.string().max(100).optional(),
  /** Another agent that a thread started, not the thread the person talks to. */
  helper: z.boolean().optional(),
  /** The turn was started by a schedule, so nobody is there to say yes. */
  scheduled: z.boolean().optional(),
})
export const ReadMainThreadInput = z.object({ caller: Caller })
export const ReadMainThreadOutput = z.object({
  /** Null when no thread is chosen. */
  mainThread: MainThreadView.nullable(),
  isThisThread: z.boolean(),
  /** What this thread should do about it, or null. */
  next: z.string().nullable(),
})
export const BindMainThreadInput = z.object({
  caller: Caller,
  automation: z.string().max(200).optional(),
  replace: z.boolean().optional(),
})
const Former = z.object({ assistant: z.string(), automation: z.string().nullable() }).nullable()
export const BindMainThreadOutput = z.object({
  bound: z.literal(true),
  /** The check to schedule in this thread. Null when the plugin wakes it, or it has named one. */
  schedule: z.object({ everyMinutes: z.number(), prompt: z.string() }).nullable(),
  /** The heartbeat this thread named. */
  automation: z.string().nullable(),
  replaced: Former,
  next: z.string(),
})
export const ReleaseMainThreadInput = z.object({ caller: Caller })
export const ReleaseMainThreadOutput = z.object({ released: Former, next: z.string() })

const former = (binding: Binding | null) =>
  binding && { assistant: mainThreadOf(binding).name, automation: binding.automation }

/** The assistant and thread that may change the main thread, or a refusal. */
function person({ assistant, thread, helper, scheduled }: z.infer<typeof Caller>) {
  if (helper) throw new ForbiddenError('Only the thread the person talks to can do this.')
  if (scheduled)
    throw new ForbiddenError(
      'A scheduled check cannot do this. The person must ask, in a new message once this turn is over.',
    )
  const app = assistantById(assistant)
  if (!app || !isThread(thread))
    throw new ConflictError(
      'This assistant did not say which thread is calling, so nothing was changed. Update its app and try again in a new thread.',
    )
  return { app, thread }
}

const askThem =
  'Ask the person: “Should this thread be your main job application manager?” On a yes, call bind_main_thread. On a no, tell them to open the thread they want and ask there, and do not ask again in this conversation.'

const leaveIt =
  'The person chose to go without a main thread. Do not ask. If they ask for one here, call bind_main_thread.'

export const readMainThread = pikkuSessionlessFunc({
  description: 'Tell an assistant’s thread which thread is the main one and how its check goes.',
  auth: false,
  readonly: true,
  input: ReadMainThreadInput,
  output: ReadMainThreadOutput,
  func: async ({ kysely }, { caller }) => {
    const binding = await readBinding(kysely)
    if (!binding) {
      const declined = readSettings()?.withoutThread?.includes(caller.assistant)
      return { mainThread: null, isThisThread: false, next: declined ? leaveIt : askThem }
    }
    const seen = await taskQueue(kysely).threadSeen()
    const isThisThread = caller.thread === binding.thread
    // This call was let through, so the calling thread has the right plugin.
    const old = !isThisThread && (await onOldPlugin(kysely, binding))
    const mainThread = mainThreadOf(binding, seen, old)
    const repair = isThisThread && ['no_heartbeat', 'stale'].includes(mainThread.state)
    return {
      mainThread,
      isThisThread,
      next: !repair
        ? null
        : mainThread.wokenBy === 'heartbeat'
          ? 'The scheduled check of this thread is not running. Look for it among this thread’s scheduled tasks. Turn it on again if it is there. If it is not, call bind_main_thread, which returns what to schedule.'
          : 'Job Applier has not heard from this thread. Its plugin listens again when this turn ends.',
    }
  },
})

export const bindMainThread = pikkuSessionlessFunc({
  description: 'Make the calling thread the main one, after the person said yes in it.',
  auth: false,
  input: BindMainThreadInput,
  output: BindMainThreadOutput,
  func: async ({ kysely }, { caller, automation: given = '', replace = false }) => {
    const { app, thread } = person(caller)
    const heartbeat = app.wokenBy === 'heartbeat'
    const automation = given.trim()
    if (automation && !heartbeat)
      throw new ConflictError('That is not the ID of a scheduled check of this thread.')
    const replaced = await bindThread(kysely, { assistant: app.id, thread, automation, replace })
    const old = replaced?.automation
    return {
      bound: true as const,
      schedule:
        heartbeat && !automation
          ? { everyMinutes: heartbeatMinutes, prompt: heartbeatPrompt }
          : null,
      automation: (await readBinding(kysely))!.automation,
      replaced: former(replaced),
      next: [
        heartbeat && !automation
          ? 'Now schedule a task inside this thread, not in a new one, with this prompt and interval. If this thread has such a task, reuse it and turn it on. Then call bind_main_thread again with its ID as automation, and poll_updates once. If you cannot schedule it, tell the person that the check is missing.'
          : heartbeat
            ? 'Call poll_updates once to check that it works.'
            : 'The plugin wakes this thread when work waits. There is nothing to schedule.',
        ...(old
          ? [
              `The former main thread has the scheduled task ${old}. Delete or pause it if you can, or ask the person to.`,
            ]
          : []),
      ].join(' '),
    }
  },
})

export const releaseMainThread = pikkuSessionlessFunc({
  description: 'Let the main thread give itself up, after the person asked for that in it.',
  auth: false,
  input: ReleaseMainThreadInput,
  output: ReleaseMainThreadOutput,
  func: async ({ kysely }, { caller }) => {
    const released = await releaseThread(kysely, person(caller).thread)
    const old = released?.automation
    return {
      released: former(released),
      next: !released
        ? 'No thread was chosen.'
        : old
          ? `Delete the scheduled task ${old} of this thread.`
          : 'There is nothing else to do.',
    }
  },
})
