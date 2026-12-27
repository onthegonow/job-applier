// How the plugin finds and calls Job Applier on this Mac.
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

const local = join(
  process.env.JOB_APPLIER_ROOT ||
    join(homedir(), 'Library/Application Support/Job Applier/Data'),
  'local',
)
export const localFile = (...parts) => join(local, ...parts)
/** Sent with every call, so the app can say when this plugin needs an update. */
const plugin = { version: '0.6.5' }

/** The status of the refusal that says how to update this plugin. */
const UPDATE_PLUGIN = 426

/** Where the guard says which of the plugin's agents is about to claim a task. */
export const guardFile = (taskId) =>
  localFile('assistant', 'guard-' + createHash('sha256').update(taskId).digest('hex'))

/**
 * Throws when the server cannot be reached or refuses. No error holds the token or a body. Only how
 * to update an old plugin is passed on in the app's words.
 */
export const call = (path, body, timeoutMs) => post('tasks/' + path, body, timeoutMs)

/**
 * The app's own tools for the main thread: `list`, or `call` with a name and an input. A refusal
 * comes back in the app's words, which are for the main thread to read.
 */
export const appTool = (path, body) => post('tools/' + path, body, 30_000, true)

/** The main thread's scheduled check: `poll`, or `acknowledge` with the last sequence it handled. */
export const updates = (path, body) => post('updates/' + path, body, 30_000, true)

/** Which thread is the main one: `read`, `bind` or `release`. `caller` says who asks. */
export const mainThread = (path, body) => post('thread/' + path, body, 30_000, true)

async function post(path, body, timeoutMs = 30_000, explain = false) {
  // Read every time: the address changes when the app restarts on another port.
  const { url, token } = JSON.parse(readFileSync(localFile('assistant-access.json'), 'utf8'))
  if (!/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/api)?$/.test(url))
    throw new Error('Expected a local address')
  const response = await fetch(`${url}/assistant/${path}`, {
    method: 'POST',
    headers: {
      Origin: new URL(url).origin,
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
      'X-Job-Applier-Plugin': plugin.version,
    },
    body: JSON.stringify(body),
    redirect: 'error',
    signal: AbortSignal.timeout(timeoutMs),
  })
  if (!response.ok) {
    // Only this refusal is about the plugin itself, so its words are passed on from every route.
    const said = explain || response.status === UPDATE_PLUGIN ? (await response.json().catch(() => null))?.message : undefined
    if (typeof said === 'string') throw new Error(said, { cause: 'tool' })
    throw new Error(`Refused with ${response.status}`, { cause: 'refused' })
  }
  return response.json()
}
