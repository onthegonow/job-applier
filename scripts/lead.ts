import { unbound } from '../packages/functions/src/job-applier/lead-feed.js'
import { leadHost } from '../packages/functions/src/job-applier/storage.js'
import { pluginVersion } from '../packages/functions/src/providers/adapters/plugin-files.js'
import { assistantApps } from '../packages/functions/src/providers/adapters/apps.js'
import { sharedAccess } from '../packages/functions/src/providers/task-access.js'
import { postSetup, setUpFromTerminal } from '../packages/functions/src/providers/terminal-setup.js'

type Caller = { assistant: string; thread?: string }

/** One request to the app on this Mac. */
function post(base: string, path: string, body: unknown, request = fetch, token?: string) {
  if (!/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/api)?$/.test(base))
    throw Error('Expected local API')
  return request(base + path, {
    method: 'POST',
    headers: {
      Origin: new URL(base).origin,
      'Content-Type': 'application/json',
      // This command is part of the app's own copy, so it calls as the plugin that copy installs.
      ...(token && { Authorization: `Bearer ${token}`, 'X-Job-Applier-Plugin': pluginVersion }),
    },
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
const closed = 'Job Applier is not running. Open it, then run this again.'

/** Asks the running app, which alone reads and changes the main thread. */
async function askApp(path: string, body: unknown, request = fetch) {
  const access = sharedAccess()
  if (!access) throw Error(closed)
  const res = await post(access.url, '/assistant/' + path, body, request, access.token).catch(
    (error: Error & { code?: string }) => {
      throw /^(ConnectionRefused|ECONNREFUSED)$/.test(error.code ?? '') ? Error(closed) : error
    },
  )
  const answer = (await res.json().catch(() => null)) as { message?: string } | null
  if (!res.ok) throw Error(answer?.message ?? 'Job Applier refused the request: ' + res.status)
  return answer
}
const bind = (caller: Caller, automation?: string, request = fetch) =>
  // The command names the thread, so it is the person's word that it replaces another.
  askApp('thread/bind', { caller, automation, replace: true }, request)

export async function lead(
  [action = 'status', value, automation]: string[],
  thread = leadHost().thread,
  request = fetch,
) {
  // Only a thread with a scheduled check uses these commands. A plugin wakes the other kind.
  const { id: assistant } = assistantApps.find(({ wokenBy }) => wokenBy === 'heartbeat')!
  if (action === 'poll') return askApp('updates/poll', { thread }, request)
  if (action === 'ack')
    return askApp('updates/acknowledge', { thread, sequence: Number(value) || 0 }, request)
  if (action === 'bind') {
    if (!value || !automation?.trim())
      throw Error('Provide the chosen thread UUID and verified heartbeat ID')
    await bind({ assistant, thread: value }, automation, request)
    return 'Bound. Verify by polling from the designated thread.'
  }
  if (action === 'status')
    // It also runs after an install, when the app was never opened.
    return askApp('thread/read', { caller: { assistant, thread } }, request).then(
      (found) => ((found as { mainThread?: object }).mainThread ? found : unbound),
      (error: Error) => error.message,
    )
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
  return setUpFromTerminal(input, {
    post: postSetup(api),
    bind: async ({ automation, ...caller }) => void (await bind(caller, automation)),
    environment,
  })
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
