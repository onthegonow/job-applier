// How the plugin finds and calls Job Applier on this Mac.
import { AsyncLocalStorage } from 'node:async_hooks'
import { createHash } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

/** The apps a chat can use, and the folder each one keeps in Application Support. */
export const apps = { dev: 'Job Applier', rc: 'Job Applier RC' }

const support = (home) => join(home, 'Library/Application Support')
const everyChat = (home) => join(support(home), apps.dev, 'plugin-target.json')
const chatFolder = (home) => join(support(home), apps.dev, 'plugin-targets')
const isChat = (id) => typeof id === 'string' && /^[\w-]{1,100}$/.test(id)
/** Choices of the newest chats are kept. An old chat goes back to the usual app. */
const KEPT = 200

const written = (target) => JSON.stringify({ target }) + '\n'
/** The app a file names, or null without the file. A damaged file never means the real data. */
function chosenIn(file) {
  let text
  try {
    text = readFileSync(file, 'utf8')
  } catch (error) {
    if (error.code === 'ENOENT') return null
    throw error
  }
  // Compared whole, as only `chooseApp` writes it.
  const target = Object.keys(apps).find((name) => text === written(name))
  if (target) return target
  throw new Error(
    `${file} does not name an app, so nothing was asked. Choose again with use_app or \`bun run plugin:target\`.`,
    { cause: 'tool' },
  )
}

/**
 * Which app these chats use and where its data is. A folder named in the environment comes first,
 * then the first chat with a choice of its own, then the choice for the whole Mac, then the usual app.
 */
export function appOf(chats = [], { env = process.env, home = homedir() } = {}) {
  const fixed = env.JOB_APPLIER_ROOT
  const at = (target) => join(support(home), apps[target], 'Data')
  if (fixed)
    return { target: Object.keys(apps).find((name) => at(name) === fixed) ?? null, root: fixed }
  for (const id of chats.filter(isChat)) {
    const target = chosenIn(join(chatFolder(home), id + '.json'))
    if (target) return { target, root: at(target) }
  }
  const target = chosenIn(everyChat(home)) ?? 'dev'
  return { target, root: at(target) }
}

/** Chooses the app of one chat, or without a chat that of every chat with no choice of its own. */
export function chooseApp(target, chat, { home = homedir() } = {}) {
  if (!Object.hasOwn(apps, target)) throw new Error('Choose dev or rc.', { cause: 'tool' })
  if (chat !== undefined && !isChat(chat))
    throw new Error('The assistant did not say which chat this is.', { cause: 'tool' })
  const folder = chatFolder(home)
  mkdirSync(folder, { recursive: true, mode: 0o700 })
  const file = chat === undefined ? everyChat(home) : join(folder, chat + '.json')
  writeFileSync(file, written(target), { mode: 0o600 })
  const age = (name) => statSync(join(folder, name), { throwIfNoEntry: false })?.mtimeMs ?? 0
  const names = readdirSync(folder).filter((name) => name !== chat + '.json')
  if (names.length >= KEPT)
    for (const name of names.sort((a, b) => age(b) - age(a)).slice(KEPT - 1))
      rmSync(join(folder, name), { force: true })
}

/** Every choice made, for `bun run plugin:target status`. */
export function choices({ home = homedir() } = {}) {
  const names = existsSync(chatFolder(home)) ? readdirSync(chatFolder(home)) : []
  return {
    everyChat: chosenIn(everyChat(home)) ?? 'dev',
    chats: Object.fromEntries(
      names.map((name) => [name.replace(/\.json$/, ''), chosenIn(join(chatFolder(home), name))]),
    ),
  }
}

const chat = new AsyncLocalStorage()
/** Everything `work` reads or asks goes to the app of these chats. One server can have several. */
export const inChat = (ids, work) => chat.run(ids, work)
/** The app of the chat that is asking now. */
export const currentApp = () => appOf(chat.getStore() ?? [process.env.CLAUDE_CODE_SESSION_ID])

/** The app as data: the target of `use_app`, or null for a folder that is neither, and its name. */
export const named = ({ target }) => ({
  target,
  appName: target ? apps[target] : 'A separate copy of Job Applier',
})

/** What an answer says when it is not about the person's usual app: a fact, never an instruction. */
export function notice({ target, root }) {
  if (target === 'dev') return null
  return target === 'rc'
    ? 'This result is from Job Applier RC, the release candidate copy of Job Applier with its own data, not from the person’s usual Job Applier.'
    : `This is from a separate copy of Job Applier with its data in ${root}, not the person’s usual one.`
}

export const localFile = (...parts) => join(currentApp().root, 'local', ...parts)
/** Sent with every call, so the app can refuse code that is not its own. */
const plugin = { version: '0.6.14' }
export const { version } = plugin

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

/**
 * What the app of these chats says against this plugin's version, or null when it takes it or cannot
 * be asked now. An app that publishes its own code is not asked: the next call runs that code.
 */
export const versionProblem = (ids, caller) =>
  inChat(ids, async () => {
    try {
      if (access(currentApp().root).plugin) return null
      await post('thread/read', { caller }, 3000)
      return null
    } catch (error) {
      return error.cause === 'version' ? error.message : null
    }
  })

/** Where the app with this data folder is, its token, and the code it publishes for this plugin. */
export const access = (root) =>
  JSON.parse(readFileSync(join(root, 'local', 'assistant-access.json'), 'utf8'))

async function post(path, body, timeoutMs = 30_000, explain = false) {
  // Read every time: the address changes when the app restarts on another port.
  const { url, token } = access(currentApp().root)
  if (!/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/api)?$/.test(url))
    throw new Error('Expected a local address')
  const [thread] = chat.getStore() ?? []
  const response = await fetch(`${url}/assistant/${path}`, {
    method: 'POST',
    headers: {
      Origin: new URL(url).origin,
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
      'X-Job-Applier-Plugin': plugin.version,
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
