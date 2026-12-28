// How a step reaches the app: as its page does, and as the assistant's plugin does. Not steps.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type {
  HTTPWiringHandlerOf,
  HTTPWiringsWithMethod,
} from '#pikku/http/pikku-http-wirings-map.gen.js'
import { postScenarioJson, requireScenarioEnv } from '#pikku/scenarios'
import { accepted, asPlugin, type Access, type Post } from './assistant.js'
import { mainThread } from '../areas/assistant.js'
import { until } from '../until.js'
import { guardAddress, guardFolder, guardedFetch } from './folders.js'

type Path = HTTPWiringsWithMethod<'POST'>
type Input<P extends Path> = HTTPWiringHandlerOf<P, 'POST'>['input']
type Output<P extends Path> = HTTPWiringHandlerOf<P, 'POST'>['output']
type Wire = Parameters<typeof requireScenarioEnv>[0]

/** The run's own data folder. Steps run on this Mac, in the process of `pikku scenario run`. */
export function dataFolder() {
  const root = process.env.JOB_APPLIER_ROOT
  if (!root) throw new Error('Start this with `bun run scenarios`, which makes a data folder.')
  guardFolder(root)
  return root
}

/** The calls that the app's own pages make. */
export function page(wire: Wire) {
  const { apiUrl } = requireScenarioEnv(wire)
  guardAddress(apiUrl)
  const request = async (method: string, path: string, body?: unknown) => {
    // As the page's own client does: `:runId` in a path is the `runId` of the body.
    const filled = path.replace(/:(\w+)/g, (_, key: string) =>
      encodeURIComponent(String((body as Record<string, unknown>)[key])),
    )
    return postScenarioJson<unknown>(apiUrl + filled, {
      method,
      headers: { Origin: new URL(apiUrl).origin },
      ...(method !== 'GET' && { body }),
      fetch: (input, init) => guardedFetch(new Request(input, init)),
    })
  }
  const post: Post = (path, body) => request('POST', path, body)
  /** Sends a page's own form, as a browser does without the app's code. Gives the next page. */
  const submit = async (path: string, fields: Record<string, string>) => {
    const headers = {
      Origin: new URL(apiUrl).origin,
      'Content-Type': 'application/x-www-form-urlencoded',
    }
    const body = String(new URLSearchParams(fields))
    const answer = await guardedFetch(new Request(apiUrl + path, { method: 'POST', headers, body }))
    return { status: answer.status, body: await answer.text() }
  }
  return {
    /** May be refused: { status, body }. */
    request,
    submit,
    /** With the types of the route. Throws the app's reason when it is refused. */
    post: <P extends Path>(path: P, body: Input<P>) => accepted<Output<P>>(post, path, body),
  }
}

/** The run's temporary folder. `app` in it is the data folder, and `home` the person's own. */
export const runFolder = () => dirname(dataFolder())
/** The text of a file by its path from the run's folder, or null while it is not there. */
export function file(path: string) {
  const at = join(runFolder(), path)
  return existsSync(at) ? readFileSync(at, 'utf8') : null
}
/** Writes a file, by the same kind of path. */
export function put(path: string, text: string) {
  const at = join(runFolder(), path)
  mkdirSync(dirname(at), { recursive: true })
  writeFileSync(at, text)
}
/** Waits for something the app does by itself. A slow machine gets the time it needs. */
export const eventually = <T>(what: string, read: () => T | Promise<T>) => until(what, read, 20_000)

/** Where the app told its assistant to call, and with what. */
export function pluginAccess() {
  const access = JSON.parse(file('app/local/assistant-access.json')!) as Access
  guardAddress(access.url)
  return access
}
/** The calls that the plugin makes: from the main thread, or from a chat that says nothing of it. */
export function plugin(thread: string | null = mainThread) {
  const post = asPlugin(pluginAccess(), guardedFetch, thread ?? undefined)
  return {
    post,
    tool: async <T>(name: string, input: object = {}) =>
      (await accepted<{ result: T }>(post, '/assistant/tools/call', { name, input })).result,
  }
}
