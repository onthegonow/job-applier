import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import {
  leadHost,
  jobApplierPaths,
  lockedApplication,
  readJson,
  writeJson,
} from '../packages/functions/src/job-applier/storage.js'

type Binding = {
  thread: string
  cursor: string
  automation: string
  polled?: number
  offered?: number
  acknowledged?: number
}
const question =
  'Which agent thread should be designated as the Job Applier Lead? See INBOX-WORKFLOW.md for setup.'
export async function lead(
  [action = 'status', value, automation]: string[],
  thread = leadHost().thread,
  folder = join(jobApplierPaths().local, 'lead'),
  request = fetch,
) {
  return lockedApplication(folder, async () => {
    const file = join(folder, 'binding.json')
    const current = readJson<Binding | null>(file, null)
    if (action === 'bind') {
      if (
        !value ||
        !/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(value) ||
        !automation?.trim()
      )
        throw Error('Provide the chosen thread UUID and verified heartbeat ID')
      if (value !== current?.thread || automation !== current.automation)
        writeJson(file, { thread: value, automation, cursor: current?.cursor ?? randomUUID() })
      return 'Bound. Verify by polling from the designated thread.'
    }
    if (action === 'status') {
      if (!current) return question
      const { thread, automation, polled, acknowledged } = current
      return {
        thread,
        automation,
        acknowledged,
        lastPoll: polled ? new Date(polled).toISOString() : null,
        state: !polled
          ? 'awaiting first poll'
          : Date.now() - polled > 35 * 60000
            ? 'stale'
            : 'recent poll',
      }
    }
    if (!current) throw Error(question)
    if (thread !== current.thread)
      throw Error('This thread is not the designated Job Applier Lead.')
    const ack = action === 'ack' ? Number(value) : undefined
    if (action !== 'poll' && (action !== 'ack' || !ack || ack !== current.offered))
      throw Error('Only acknowledge the last delivered batch')
    const base = leadHost().api
    if (!/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/api)?$/.test(base))
      throw Error('Expected local API')
    const res = await request(base + '/editor/events', {
      method: 'POST',
      headers: { Origin: new URL(base).origin, 'Content-Type': 'application/json' },
      redirect: 'error',
      signal: AbortSignal.timeout(10000),
      body: JSON.stringify({ session: current.cursor, ack }),
    })
    if (!res.ok) throw Error('Local feed unavailable: ' + res.status)
    const result = (await res.json()) as { events: { sequence: number }[] }
    if (!Array.isArray(result.events)) throw Error('Invalid event feed')
    if (ack) {
      writeJson(file, { ...current, acknowledged: ack, offered: undefined })
      return { acknowledged: ack, more: !!result.events.length }
    }
    writeJson(file, { ...current, polled: Date.now(), offered: result.events.at(-1)?.sequence })
    return result
  })
}
async function main() {
  console.log(JSON.stringify(await lead(leadHost().args)))
}
if (import.meta.main) void main()
