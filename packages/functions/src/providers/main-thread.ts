import type { Kysely } from 'kysely'
import type { z } from 'zod'
import type { DB } from '#job-db/schema.gen.js'
import type { MainThreadView } from '../functions/providers/provider.schemas.js'
import { newUpdates } from '../job-applier/inbox.js'
import { checkState, silentMs, wakeAfter, type Binding } from '../job-applier/lead-feed.js'
import { isPaused } from '../job-applier/pause.js'
import { assistantApps } from './adapters/apps.js'
import { taskQueue } from './task-queue.js'

/**
 * What the main thread should be woken for now, whichever assistant it is in and however it is
 * woken: tasks it has to hand out, and updates if it is one that reads them. Nothing is while work
 * is paused. Tasks count as announced from here on, unless the thread lost the notice (`repeat`).
 */
export async function whatWaits(kysely: Kysely<DB>, main: Binding, repeat = false) {
  if (await isPaused({ kysely })) return { tasks: 0, updates: 0, newest: null }
  const after = wakeAfter(main)
  return {
    tasks: await taskQueue(kysely).announce(repeat, main.assistant),
    ...(after === null
      ? { updates: 0, newest: null }
      : await newUpdates(kysely, main.cursor, after)),
  }
}

// The plugin's waiter calls in every few seconds, so a longer silence means it is not running.
const listeningMs = 90_000

/**
 * What the app has from the main thread itself since it was chosen, for either assistant. `called`
 * is its last answered call, and `last` counts the plugin's waiter too. A turn can be long and
 * quiet, so a call counts for a while, unless the waiter listened after it: then its silence tells.
 */
export async function heardFrom(kysely: Kysely<DB>, { assistant, boundMs, polledMs }: Binding) {
  const queue = taskQueue(kysely)
  const app = assistantApps.find(({ id }) => id === assistant)
  // A call from before this thread was chosen came from another one.
  const since = (at: number | null) => (at && at >= (boundMs ?? 0) ? at : 0)
  const called = Math.max(since(await queue.calledAt(assistant)), since(polledMs))
  const listened = app?.wokenBy === 'plugin' ? since(await queue.threadSeen()) : 0
  const present =
    Date.now() - listened <= listeningMs || (called >= listened && Date.now() - called <= silentMs)
  return {
    called: called || null,
    last: Math.max(called, listened) || null,
    present,
    /** It used the app's tools and is still there. */
    works: called > 0 && present,
  }
}

/**
 * Whether the last thing heard from the main thread was a call refused for its old plugin. Choosing
 * a thread again, or any call that is let through, ends it.
 */
export async function onOldPlugin(kysely: Kysely<DB>, binding: Binding) {
  const refused = await taskQueue(kysely).oldSeen(binding.assistant)
  if (!refused) return false
  return refused > Math.max(binding.boundMs ?? 0, (await heardFrom(kysely, binding)).last ?? 0)
}

/**
 * The main thread as people see it. `heard` is the `last` of `heardFrom`, which is how a
 * thread without a schedule shows that it is there. `old` is what `onOldPlugin` says.
 */
export function mainThreadOf(
  binding: Binding,
  heard: number | null = null,
  old = false,
): z.infer<typeof MainThreadView> {
  const { id, name, wokenBy } = assistantApps.find(({ id }) => id === binding.assistant)!
  const boundAt = binding.boundMs
  const about = { assistant: id, name, wokenBy, wake: binding.wake!, boundAt }
  if (wokenBy === 'heartbeat')
    return {
      ...about,
      lastCheck: binding.polledMs,
      state: old ? 'old_plugin' : checkState(binding),
    }
  return { ...about, lastCheck: heard, state: old ? 'old_plugin' : heard ? 'checking' : 'waiting' }
}
