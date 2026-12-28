// `bun run flows`: whole flows of the app, end to end, with nobody at the keyboard.
//
// Each flow gets the real server in a process of its own, on made-up data, with temporary folders
// and a port of its own. The flow does what a person does in the app, through the calls the app's
// pages make, and a stand-in assistant answers the tasks the app hands out. Nothing real can be
// reached: the server has no network and may start no program, and every address and folder is
// checked first.
//
// To add a flow, copy `role-examples.ts`, export a `Flow` and add it to `index.ts`:
//
//   export const myFlow: Flow = {
//     name: 'my-flow',                       // for --flow, in lower case with dashes
//     title: 'What a person gets done',
//     data: 'filled',                        // default: a tracker after weeks of use. Or 'empty'.
//     async prepare({ home, seed }) {},      // optional, before the server starts
//     async run({ api, assistant, step, until }) {
//       assistant.on({ name: 'posting', kind: 'text', when: /words of its prompt/, answer: {…} })
//       const { id } = await step('start it', () => api.post('/some/route', { … }))
//       const done = await until('the result', async () => {
//         const now = await api.post('/some/route/read', { id })
//         return now.state === 'ready' && now
//       })
//       assert.equal(done.…, …)              // the end state, as a page would read it
//     },
//   }
//
// What `run` gets (`Ctx`):
//   api.post(path, body)    A call of the app's own page, with the route's types. Stops if refused.
//   api.request(method, path, body?)   The same without types or a stop: { status, body }. A body of
//                           `URLSearchParams` is sent as a page's own form sends it.
//   api.tool(name, input)   One of the tools the main thread has.
//   assistant               The stand-in. `on(fixture)` adds an answer for one kind of task,
//                           `names()` lists the fixtures that answered, `answered` has the prompts.
//                           A task that no fixture fits fails the flow. See `assistant.ts`.
//   plugin(path, body)      A call of the plugin, for its other routes: { status, body }.
//   until(what, read, ms?)  Lets the assistant work, then reads, until `read` gives something true.
//                           Only here (or in `assistant.work()`) are tasks answered.
//   step(label, fn)         Names a part of the flow, for the reason of a failure and the log.
//   schedule(name)          Runs one of the app's schedules now. None runs by itself.
//   folders                 { base, home, root }: the temporary folders.
//   file(path)              The text of a file by its path from `base`, or null. For what a stand-in
//                           program or address was sent. What a page shows is read through `api`.
//   log(text)               A line in the log, which is kept when the flow fails.
//
// Pauses of the app's workflows last at most 0.1 seconds here. A wait that gives up after a number
// of looks therefore gives up much sooner: `env.LIVE_SERVER_PAUSE_MS` in `prepare` makes them longer.
// Whatever the app compares with the clock still takes its real time, such as the 15 seconds that
// an outreach approval can be taken back. Give `until` a longer limit there.
import type {
  HTTPWiringHandlerOf,
  HTTPWiringsWithMethod,
} from '#pikku/http/pikku-http-wirings-map.gen.js'
import { mainThread } from '../lib/fixtures/areas/assistant.js'
import {
  dropLog,
  flowApp,
  flowFolders,
  guardedFetch,
  keepLog,
  seed,
  type Folders,
} from '../lib/fixtures/flow-app.js'
import { accepted, asPlugin, Deviation, standIn, type Post, type StandIn } from './assistant.js'

type Path = HTTPWiringsWithMethod<'POST'>
type Input<P extends Path> = HTTPWiringHandlerOf<P, 'POST'>['input']
type Output<P extends Path> = HTTPWiringHandlerOf<P, 'POST'>['output']

export type Api = {
  post: <P extends Path>(path: P, body: Input<P>) => Promise<Output<P>>
  request: (
    method: string,
    path: string,
    body?: unknown,
  ) => Promise<{ status: number; body: unknown }>
  tool: <T = unknown>(name: string, input?: object) => Promise<T>
}

export type Ctx = {
  api: Api
  assistant: StandIn
  plugin: Post
  until: <T>(
    what: string,
    read: () => Promise<T>,
    limitMs?: number,
  ) => Promise<Exclude<T, false | null | undefined | 0 | ''>>
  step: <T>(label: string, work: () => Promise<T>) => Promise<T>
  schedule: (name: string) => Promise<void>
  folders: Pick<Folders, 'base' | 'home' | 'root'>
  file: Folders['file']
  log: (text: string) => void
}

/**
 * Before the server starts. `put` writes a file by its path from `base`, and `program` one the
 * server may start. `env` and `programs` change what the server gets and may start.
 */
export type Setup = Pick<
  Folders,
  'base' | 'home' | 'root' | 'env' | 'programs' | 'program' | 'put'
> & {
  /** Adds rows to the database. */
  seed: (fill: (db: ReturnType<Folders['database']>) => Promise<unknown>) => Promise<void>
}

export type Flow = {
  name: string
  title: string
  data?: 'empty' | 'filled'
  prepare?(setup: Setup): Promise<void>
  run(ctx: Ctx): Promise<void>
}

export type Result = {
  name: string
  passed: boolean
  seconds: number
  reason?: string
  /** What happened, when it failed. */
  log?: string
  /** The folders, when they were kept. */
  kept?: string
}

const flowLimitMs = 120_000
const stops = new Set<() => Promise<void>>()
/** Ends every server and removes every folder, for a run that is broken off. */
export const stopFlows = async () => void (await Promise.all([...stops].map((stop) => stop())))

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error))
const seconds = (since: number) => Math.round((Date.now() - since) / 10) / 100

export async function runFlow(flow: Flow, keep = false): Promise<Result> {
  const { name } = flow
  const started = Date.now()
  const lines: string[] = []
  const log = (text: string) => void lines.push(`${seconds(started).toFixed(2)}s ${text}`)
  const result: Result = { name, passed: false, seconds: 0 }
  const during: string[] = []
  let failedIn: string | undefined
  let last: string | undefined
  let folders: Folders | undefined
  let app: Awaited<ReturnType<typeof flowApp>> | undefined
  let over = false

  let cleaned: Promise<void> | undefined
  const clean = () =>
    (cleaned ??= (async () => {
      over = true
      await app?.kill()
      if (keep) result.kept = folders?.base
      else folders?.remove()
    })())
  stops.add(clean)

  const step: Ctx['step'] = async (label, work) => {
    during.push(label)
    log(`== ${label}`)
    try {
      const value = await work()
      last = label
      return value
    } catch (error) {
      // The innermost step is the one that says most.
      failedIn ??= during.join(' > ')
      throw error
    } finally {
      during.pop()
    }
  }

  async function play() {
    dropLog(name)
    folders = await flowFolders(name, flow.data ?? 'filled')
    const made = folders
    await step('prepare', async () =>
      flow.prepare?.({
        ...made,
        // `program` adds to the list of the folders themselves.
        program: (file, code) => made.program(file, code),
        seed: (fill) => seed(made, fill),
      }),
    )
    app = await step('start the server', () => flowApp(made))
    // The time ran out while it started.
    if (over) return app.kill()
    const running = app
    const { origin, access } = running

    const request: Api['request'] = async (method, path, body) => {
      const form = body instanceof URLSearchParams
      const type = form ? 'application/x-www-form-urlencoded' : 'application/json'
      const answer = await guardedFetch(
        new Request(origin + path, {
          method,
          headers: { Origin: origin, 'Content-Type': type },
          ...(body !== undefined && { body: form ? body.toString() : JSON.stringify(body) }),
        }),
      )
      const text = await answer.text()
      log(`${method} ${path} ${answer.status}`)
      try {
        return { status: answer.status, body: text ? (JSON.parse(text) as unknown) : null }
      } catch {
        return { status: answer.status, body: text }
      }
    }
    const thread = flow.data === 'empty' ? undefined : mainThread
    const plugin = asPlugin(access, guardedFetch, thread)
    const assistant = standIn(plugin, thread)
    // As the page's own client does: `:runId` in a path is the `runId` of the body.
    const fromPage: Post = (path, body) =>
      request(
        'POST',
        path.replace(/:(\w+)/g, (_, key: string) =>
          encodeURIComponent(String((body as Record<string, unknown>)[key])),
        ),
        body,
      )

    await flow.run({
      api: {
        post: (path, body) => accepted(fromPage, path, body),
        request,
        tool: async <T>(tool: string, input: object = {}) => {
          log(`tool ${tool}`)
          const path = '/assistant/tools/call'
          return (await accepted<{ result: T }>(plugin, path, { name: tool, input })).result
        },
      },
      assistant,
      plugin,
      step,
      schedule: (each) => step(`run ${each}`, () => running.schedule(each)),
      folders: { base: made.base, home: made.home, root: made.root },
      file: made.file,
      log,
      async until(what, read, limitMs = 20_000) {
        for (const end = Date.now() + limitMs; Date.now() < end && !over;) {
          const before = assistant.names().length
          await assistant.work()
          for (const each of assistant.names().slice(before)) log(`answered “${each}”`)
          const value = await read()
          if (value) return value as Exclude<typeof value, false | null | undefined | 0 | ''>
          await new Promise((resolve) => setTimeout(resolve, 25))
        }
        const answered = assistant.names().join(', ') || 'none'
        throw new Deviation(
          `Waited ${limitMs / 1000} s for ${what}. Tasks answered so far: ${answered}.`,
        )
      },
    })
  }

  let timer: ReturnType<typeof setTimeout> | undefined
  const tooLong = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      failedIn ??= during.join(' > ')
      reject(new Deviation(`It took longer than ${flowLimitMs / 1000} seconds.`))
    }, flowLimitMs)
  })
  try {
    await Promise.race([play(), tooLong])
    result.passed = true
  } catch (error) {
    const where = failedIn ? `in “${failedIn}”: ` : last ? `after “${last}”: ` : ''
    result.reason = where + messageOf(error)
    const trail = error instanceof Error ? error.stack : ''
    // Without the list of every route.
    const output = (app?.output() ?? '').replace(/^\t- .*\n/gm, '')
    result.log = keepLog(
      name,
      [`${flow.title}\n${result.reason}`, trail, lines.join('\n'), `The server:\n${output}`].join(
        '\n\n',
      ),
    )
  } finally {
    clearTimeout(timer)
    await clean()
    stops.delete(clean)
  }
  result.seconds = seconds(started)
  return result
}

/** Runs these flows, a few at a time, and gives each result as soon as it is there. */
export async function runFlows(
  flows: readonly Flow[],
  { jobs, keep, tell }: { jobs: number; keep: boolean; tell: (result: Result) => void },
) {
  const results: Result[] = []
  const waiting = [...flows]
  const worker = async () => {
    for (let flow = waiting.shift(); flow; flow = waiting.shift()) {
      const result = await runFlow(flow, keep)
      results.push(result)
      tell(result)
    }
  }
  await Promise.all(Array.from({ length: Math.min(jobs, flows.length) }, worker))
  return flows.map(({ name }) => results.find((result) => result.name === name)!)
}
