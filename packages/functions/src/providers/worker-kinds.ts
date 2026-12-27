import type { z } from 'zod'
import type { Capability } from './contract.js'

type Kind = z.infer<typeof Capability>
const kinds: Record<string, readonly Kind[]> = {
  'job-applier:worker': ['text'],
  'job-applier:mail-reader': ['connector.gmail.read'],
  // Reads the calendar and one thread of mail, and changes neither.
  'job-applier:scheduler': ['connector.calendar.read'],
  // Sends one approved reply. It is a worker of its own, so no reader can ever send.
  'job-applier:mail-sender': ['connector.gmail.send'],
  'job-applier:browser-worker': ['browser.read', 'browser.act'],
}
/** Everything that some worker can do. */
export const workerKinds: readonly Kind[] = Object.values(kinds).flat()

/**
 * What a worker may claim. The plugin names the agent only after its guard saw that agent, so
 * mail and pages from strangers never reach one that is not held to its few tools.
 */
export const kindsFor = (worker = 'job-applier:worker'): readonly Kind[] =>
  Object.hasOwn(kinds, worker) ? kinds[worker] : []
