import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import {
  leadHost,
  jobApplierPaths,
  lockedApplication,
  readJson,
  writeJson,
} from '../packages/functions/src/job-applier/storage.js'
import { postSetup, setUpFromTerminal } from '../packages/functions/src/providers/terminal-setup.js'

type Binding = {
  thread: string
  cursor: string
  automation: string
  polled?: number
  offered?: number
  acknowledged?: number
}
/** One request to the app on this Mac. */
function post(base: string, path: string, body: unknown, request = fetch) {
  if (!/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/api)?$/.test(base))
    throw Error('Expected local API')
  return request(base + path, {
    method: 'POST',
    headers: { Origin: new URL(base).origin, 'Content-Type': 'application/json' },
    redirect: 'error',
    signal: AbortSignal.timeout(10000),
    body: JSON.stringify(body),
  })
}
/**
 * The main agent's tools, the same for either assistant: `tools` lists them, and
 * `tool NAME '{"json":"input"}'` calls one and gives `result` or `error`. The app runs the function behind the page's button.
 */
export async function operate(
  [action, name, input = '{}']: string[],
  api = leadHost().api,
  request = fetch,
) {
  const res =
    action === 'tools'
      ? await post(api, '/assistant/tools/list', {}, request)
      : await post(api, '/assistant/tools/call', { name, input: JSON.parse(input) }, request)
  const answer = (await res.json().catch(() => null)) as { message?: string } | null
  // A refusal in the app's own words, such as a version that is no longer the latest.
  if (!res.ok) return { error: answer?.message ?? 'Job Applier refused the request: ' + res.status }
  return answer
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
    const res = await post(leadHost().api, '/editor/events', { session: current.cursor, ack }, request)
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
/** `job-applier setup` for an installation that ships only this script. */
export async function setup(args: string[], { api, environment } = leadHost()) {
  const option = (name: string) => {
    const at = args.indexOf('--' + name)
    return at < 0 ? undefined : args[at + 1]
  }
  const input = {
    answer: option('answer'),
    thread: option('thread'),
    automation: option('automation'),
  }
  const bind = async (thread: string, automation: string) => {
    await lead(['bind', thread, automation])
  }
  return setUpFromTerminal(input, { post: postSetup(api), bind, environment })
}
async function main() {
  const { args } = leadHost()
  const [action, ...rest] = args
  const operating = action === 'tools' || action === 'tool'
  console.log(
    JSON.stringify(await (action === 'setup' ? setup(rest) : operating ? operate(args) : lead(args))),
  )
}
if (import.meta.main) void main()
