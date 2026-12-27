import {
  bindThread,
  checkFeed,
  checkState,
  leadFolder,
  readBinding,
  unbound,
} from '../packages/functions/src/job-applier/lead-feed.js'
import { leadHost } from '../packages/functions/src/job-applier/storage.js'
import { postSetup, setUpFromTerminal } from '../packages/functions/src/providers/terminal-setup.js'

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
export async function lead(
  [action = 'status', value, automation]: string[],
  thread = leadHost().thread,
  folder = leadFolder(),
  request = fetch,
) {
  if (action === 'poll' || action === 'ack')
    return checkFeed(
      { thread, ack: action === 'ack' ? Number(value) || 0 : undefined },
      async (input) => {
        const res = await post(leadHost().api, '/editor/events', input, request)
        if (!res.ok) throw Error('Local feed unavailable: ' + res.status)
        return (await res.json()) as { events: { sequence: number }[] }
      },
      folder,
    )
  if (action === 'bind') {
    if (!value || !automation?.trim())
      throw Error('Provide the chosen thread UUID and verified heartbeat ID')
    // The command names the thread, so it is the person's word that it replaces another.
    await bindThread({ thread: value, automation, replace: true }, folder)
    return 'Bound. Verify by polling from the designated thread.'
  }
  if (action === 'status') {
    const current = readBinding(folder)
    if (!current) return unbound
    const { thread, automation, polled, acknowledged } = current
    return {
      thread,
      automation,
      acknowledged,
      lastPoll: polled ? new Date(polled).toISOString() : null,
      state: {
        no_heartbeat: 'heartbeat missing',
        waiting: 'awaiting first poll',
        stale: 'stale',
        checking: 'recent poll',
      }[checkState(current)],
    }
  }
  throw Error('Unknown action. Use status, bind, poll, ack, tools, tool or setup.')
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
    JSON.stringify(
      await (action === 'setup' ? setup(rest) : operating ? operate(args) : lead(args)),
    ),
  )
}
if (import.meta.main) void main()
