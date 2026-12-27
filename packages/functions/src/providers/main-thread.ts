import type { Kysely } from 'kysely'
import type { z } from 'zod'
import type { DB } from '#job-db/schema.gen.js'
import type { MainThreadView } from '../functions/providers/provider.schemas.js'
import { newUpdates } from '../job-applier/inbox.js'
import { checkState, wakeAfter, type Binding } from '../job-applier/lead-feed.js'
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

/**
 * Whether the last thing heard from the main thread was a call refused for its old plugin. Choosing
 * a thread again, or any call that is let through, ends it.
 */
export async function onOldPlugin(kysely: Kysely<DB>, { assistant, boundMs, polledMs }: Binding) {
  const queue = taskQueue(kysely)
  const refused = await queue.oldSeen(assistant)
  if (!refused) return false
  return refused > Math.max(boundMs ?? 0, polledMs ?? 0, (await queue.threadSeen()) ?? 0)
}

/**
 * The main thread as people see it. `listened` is when the plugin's waiter last called in, which is
 * how a thread without a schedule shows that it is there. `old` is what `onOldPlugin` says.
 */
export function mainThreadOf(
  binding: Binding,
  listened: number | null = null,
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
  // A call from before this thread was chosen came from another one.
  const lastCheck = listened && listened >= (boundAt ?? 0) ? listened : null
  return { ...about, lastCheck, state: old ? 'old_plugin' : lastCheck ? 'checking' : 'waiting' }
}
