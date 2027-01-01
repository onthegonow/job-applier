// The one stand-in for a person's assistant. It collects tasks of every kind (text, browser, mail,
// calendar) over the plugin's own routes and answers them from fixtures. It opens no page and reads
// no mail: whatever a real worker would find out there is in the fixture's answer.
import { randomUUID } from 'node:crypto'
import type { z } from 'zod'
import type {
  ClaimTaskOutput,
  ListTasksOutput,
  ReadTaskPartOutput,
  SubmitTaskOutput,
  TaskStepOutput,
} from '../../../../src/schemas/assistant/tasks.schemas.js'
import type { Capability } from '../../../../src/providers/contract.js'
import {
  pluginHeader,
  pluginVersion,
  threadHeader,
} from '../../../../src/providers/adapters/plugin-files.js'
import { kindsFor } from '../../../../src/providers/worker-kinds.js'

export type Kind = z.infer<typeof Capability>

/** The run and the app no longer agree, or the app did something else than expected. */
export class Deviation extends Error {
  override name = 'Deviation'
}

/** Calls the app as the plugin does. */
export type Post = (path: string, body: unknown) => Promise<{ status: number; body: unknown }>
export type Access = { url: string; token: string }

/**
 * What the plugin sends with each call. `thread` is the chat that calls, if it says so, and
 * `version` that of the plugin.
 */
export const asPlugin =
  (
    { url, token }: Access,
    send: (request: Request) => Promise<Response> = fetch,
    thread?: string,
    version = pluginVersion,
  ): Post =>
  async (path, body) => {
    const answer = await send(
      new Request(url + path, {
        method: 'POST',
        headers: {
          Origin: new URL(url).origin,
          'Content-Type': 'application/json',
          Authorization: 'Bearer ' + token,
          [pluginHeader]: version,
          ...(thread && { [threadHeader]: thread }),
        },
        body: JSON.stringify(body),
      }),
    )
    const text = await answer.text()
    try {
      return { status: answer.status, body: text ? JSON.parse(text) : null }
    } catch {
      return { status: answer.status, body: { message: 'This is not an answer of Job Applier.' } }
    }
  }

/** The body of an answer, or a stop with the reason the app gave. */
export async function accepted<T>(post: Post, path: string, body: unknown) {
  const { status, body: answer } = await post(path, body)
  if (status === 200) return answer as T
  const { message } = (answer ?? {}) as { message?: string }
  throw new Deviation(`${path} was refused with ${status}: ${message ?? 'no reason given'}`)
}

export type Task = {
  id: string
  kind: Kind
  /** All of it, with the rules the app puts before it. */
  prompt: string
  /** The JSON Schema of the answer. */
  schema: Record<string, unknown>
  /** Makes one of the calls that the prompt names, such as leave to send, and gives its answer. */
  step(name: string, input?: Record<string, unknown>): Promise<unknown>
}
export type Fixture = {
  /** What `answered` calls it. */
  name: string
  kind: Kind
  /** Tells tasks of one kind apart by their prompt. Left out, it answers every task of the kind. */
  when?: RegExp
  /** The answer, or what works it out from the task. */
  answer: object | ((task: Task) => object | Promise<object>)
  /** It can come at any time, so it is answered and not counted. */
  inBetween?: true
}

const workers = ['worker', 'mail-reader', 'scheduler', 'mail-sender', 'browser-worker'].map(
  (name) => 'job-applier:' + name,
)

export type StandIn = ReturnType<typeof standIn>

/** `thread` is the main thread that hands out the work. */
export function standIn(post: Post, thread: string = randomUUID()) {
  const fixtures: Fixture[] = []
  const answered: { name: string; kind: Kind; prompt: string }[] = []

  /** Claims one task as the plugin's agent for its kind, and reads all of its prompt. */
  async function claim(taskId: string, kind: Kind): Promise<(Task & { token: string }) | null> {
    const worker = workers.find((name) => kindsFor(name).includes(kind))
    if (!worker) throw new Deviation(`No worker of the plugin does “${kind}”.`)
    const { claim: got } = await accepted<z.infer<typeof ClaimTaskOutput>>(
      post,
      '/assistant/tasks/claim',
      { taskId, sessionId: thread, worker },
    )
    if (!got) return null
    const { claimToken, parts, schema } = got
    let { prompt } = got
    for (let part = 2; part <= parts; part++) {
      const { next } = await accepted<z.infer<typeof ReadTaskPartOutput>>(
        post,
        '/assistant/tasks/part',
        { taskId, claimToken, part },
      )
      if (!next) throw new Deviation(`Part ${part} of ${parts} of a prompt is missing.`)
      prompt += next.prompt
    }
    const step = async (name: string, input: Record<string, unknown> = {}) => {
      const { live, answer } = await accepted<z.infer<typeof TaskStepOutput>>(
        post,
        '/assistant/tasks/step',
        { taskId, claimToken, name, input },
      )
      if (!live) throw new Deviation(`The claim was over at the call ${name}.`)
      return answer
    }
    return { id: taskId, kind, prompt, schema, step, token: claimToken }
  }

  return {
    thread,
    /** Adds an answer. The first one that fits a task has it. */
    on(fixture: Fixture) {
      fixtures.push(fixture)
    },
    /** Every task answered so far, in order. */
    answered: answered as readonly (typeof answered)[number][],
    /** The names of the fixtures that answered, in order. */
    names: () => answered.map(({ name }) => name),
    /**
     * Answers every task that waits now, and says how many. It stops at a task that no fixture
     * fits, and at an answer the app does not take.
     */
    async work() {
      const { tasks } = await accepted<z.infer<typeof ListTasksOutput>>(
        post,
        '/assistant/tasks/list',
        {},
      )
      let done = 0
      for (const { taskId, kind } of tasks) {
        const task = await claim(taskId, kind as Kind)
        // Taken back in between, for example because its run ended.
        if (!task) continue
        const { token, ...shown } = task
        const fixture = fixtures.find(
          (each) => each.kind === kind && (each.when?.test(task.prompt) ?? true),
        )
        if (!fixture) {
          const end = task.prompt.replace(/\s+/g, ' ').slice(-300)
          throw new Deviation(`No fixture answers this “${kind}” task: …${end}`)
        }
        const { name, answer } = fixture
        const value = typeof answer === 'function' ? await answer(shown) : answer
        const { result, message } = await accepted<z.infer<typeof SubmitTaskOutput>>(
          post,
          '/assistant/tasks/submit',
          { taskId, claimToken: token, answer: JSON.stringify(value) },
        )
        if (result !== 'accepted')
          throw new Deviation(`The answer “${name}” was not taken: ${message}`)
        if (!fixture.inBetween) answered.push({ name, kind: shown.kind, prompt: shown.prompt })
        done++
      }
      return done
    },
  }
}
