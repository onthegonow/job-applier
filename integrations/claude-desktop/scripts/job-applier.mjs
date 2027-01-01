// How the plugin finds and calls Job Applier on this Mac.
import { AsyncLocalStorage } from 'node:async_hooks'
import { createHash } from 'node:crypto'
import { readFileSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

/** Where the app keeps its data, and whether that is the person's usual folder. */
export function appData({ env = process.env, home = homedir() } = {}) {
  const usual = join(home, 'Library/Application Support/Job Applier/Data')
  const root = env.JOB_APPLIER_ROOT || usual
  return { root, usual: root === usual }
}

const isChat = (id) => typeof id === 'string' && /^[\w-]{1,100}$/.test(id)
const chat = new AsyncLocalStorage()
/** Every call in `work` says that it comes from this chat. One server can have several. */
export const inChat = (ids, work) => chat.run(ids, work)

/** What an answer says when it is not about the person's usual data: a fact, never an instruction. */
export function notice() {
  const { root, usual } = appData()
  return usual
    ? null
    : `This is from a separate copy of Job Applier with its data in ${root}, not the person’s usual one.`
}

export const localFile = (...parts) => join(appData().root, 'local', ...parts)
/** Sent with every call, so the app can refuse code that is not its own. */
const plugin = { version: '0.6.17' }
export const { version } = plugin

/**
 * The version of the plugin that started this program, if it is another one and the app cannot
 * replace it, such as an upload to the person's Claude account. The app publishes this file, so it
 * runs in such a copy too. The app knows its own copies from the assistant's settings: they are in
 * its data folder, or in the assistant's folder for installed plugins.
 */
function otherCopy(root) {
  try {
    const folder = realpathSync(join(dirname(process.argv[1]), '..'))
    if (folder.startsWith(realpathSync(root) + '/') || folder.includes('/plugins/cache/')) return null
    const { version } = JSON.parse(readFileSync(join(folder, '.claude-plugin/plugin.json'), 'utf8'))
    return /^[\d.]{1,20}$/.test(version) && version !== plugin.version ? version : null
  } catch {
    return null
  }
}

/** The status of the refusal that says how to update this plugin. Its error has the cause `version`. */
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

/**
 * Whether Claude has to ask the person before this call: `allow`, `ask`, or null to leave it to
 * Claude. The app decides, because it holds the person's choice and knows what each call does.
 */
export const questionFor = async (tool, input) =>
  (await post('tools/question', { tool, input }, 3000)).decision

/** The main thread's scheduled check: `poll`, or `acknowledge` with the last sequence it handled. */
export const updates = (path, body) => post('updates/' + path, body, 30_000, true)

/** Which thread is the main one: `read`, `bind` or `release`. `caller` says who asks. */
export const mainThread = (path, body) => post('thread/' + path, body, 30_000, true)

/** Where the app with this data folder is, its token, and the code it publishes for this plugin. */
export const access = (root) =>
  JSON.parse(readFileSync(join(root, 'local', 'assistant-access.json'), 'utf8'))

async function post(path, body, timeoutMs = 30_000, explain = false) {
  // Read every time: the address changes when the app restarts on another port.
  const { root } = appData()
  const { url, token } = access(root)
  if (!/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/api)?$/.test(url))
    throw new Error('Expected a local address')
  const [thread] = chat.getStore() ?? []
  const copy = otherCopy(root)
  const response = await fetch(`${url}/assistant/${path}`, {
    method: 'POST',
    headers: {
      Origin: new URL(url).origin,
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
      'X-Job-Applier-Plugin': plugin.version,
      // Without this the app would take the copy to be as new as the code it loaded.
      ...(copy && { 'X-Job-Applier-Copy': copy }),
      // So the app knows that its main thread is there, and shows that to the person.
      ...(isChat(thread) && { 'X-Job-Applier-Thread': thread }),
    },
    body: JSON.stringify(body),
    redirect: 'error',
    signal: AbortSignal.timeout(timeoutMs),
  })
  if (!response.ok) {
    // Only this refusal is about the plugin itself, so its words are passed on from every route.
    const old = response.status === UPDATE_PLUGIN
    const said = explain || old ? (await response.json().catch(() => null))?.message : undefined
    if (typeof said === 'string') throw new Error(said, { cause: old ? 'version' : 'tool' })
    throw new Error(`Refused with ${response.status}`, { cause: 'refused' })
  }
  return response.json()
}
