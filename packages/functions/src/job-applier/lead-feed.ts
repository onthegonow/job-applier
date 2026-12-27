import { join } from 'node:path'
import { ConflictError } from '#pikku/error'
import { saveLocal } from '../providers/task-access.js'
import { jobApplierPaths, lockedApplication, readJson } from './storage.js'

/** The chosen main thread and its place in the feed of updates. */
export type Binding = {
  thread: string
  cursor: string
  automation: string
  polled?: number
  offered?: number
  acknowledged?: number
}
/** Reads the feed for one subscriber, after moving its place to `ack`. */
type Feed<T> = (input: { session: string; ack?: number }) => Promise<T>

export const leadFolder = () => join(jobApplierPaths().local, 'lead')
export const bindingFile = (folder: string) => join(folder, 'binding.json')
export const unbound =
  'Which agent thread should be designated as the Job Applier Lead? See INBOX-WORKFLOW.md for setup.'

/**
 * The main thread's next updates, or its word that it handled the last ones it was given. The lead
 * command and the assistant's tools both come here, so there is one place in the feed and one rule
 * for who may move it.
 */
export async function checkFeed<T extends { events: { sequence: number }[] }>(
  { thread, ack }: { thread?: string; ack?: number },
  read: Feed<T>,
  folder = leadFolder(),
) {
  return lockedApplication(folder, async () => {
    const file = bindingFile(folder)
    const current = readJson<Binding | null>(file, null)
    if (!current) throw new ConflictError(unbound)
    if (thread !== current.thread)
      throw new ConflictError('This thread is not the designated Job Applier Lead.')
    if (ack !== undefined && (!ack || ack !== current.offered))
      throw new ConflictError('Only acknowledge the last delivered batch')
    const result = await read({ session: current.cursor, ack })
    if (!Array.isArray(result.events)) throw new Error('Invalid event feed')
    if (ack) {
      saveLocal(file, { ...current, acknowledged: ack, offered: undefined })
      return { acknowledged: ack, more: !!result.events.length }
    }
    saveLocal(file, { ...current, polled: Date.now(), offered: result.events.at(-1)?.sequence })
    return result
  })
}
