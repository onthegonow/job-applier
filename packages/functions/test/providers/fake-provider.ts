import {
  Capability,
  type Provider,
  type TaskError,
  type TaskRequest,
  type TaskResult,
  type TaskState,
} from '../../src/providers/contract.js'
import type { z } from 'zod'
import { parseAnswer } from '../../src/providers/parse-answer.js'

type Asked = {
  /** Only for a question like this. Runs that ask at the same moment come in no fixed order. */
  when?: RegExp
}
export type FakeReply = ({ answer: string } | { error: TaskError } | { hang: true }) & Asked
/** Answers from what is asked, for what has a new ID in each test. */
type FromPrompt = { from: (prompt: string) => string } & Asked

/** Waits out a turn that never answers, until the caller cancels or the deadline passes. */
function hang({ signal, deadlineMs }: TaskRequest<unknown>): Promise<TaskError> {
  return new Promise((resolve) => {
    const finish = (code: 'cancelled' | 'timeout', message: string) => {
      clearTimeout(timer)
      signal.removeEventListener('abort', cancel)
      resolve({ code, message, effects: 'none' })
    }
    const cancel = () => finish('cancelled', 'The task was cancelled.')
    const timer = setTimeout(() => finish('timeout', 'The task took too long.'), deadlineMs)
    signal.addEventListener('abort', cancel, { once: true })
    if (signal.aborted) cancel()
  })
}

/** Answers each task it starts with the next scripted reply that is for its question. */
export function fakeProvider(
  script: readonly (FakeReply | FromPrompt)[],
): Provider & { calls: TaskRequest<unknown>[] } {
  const calls: TaskRequest<unknown>[] = []
  const used = new Set<number>()
  const tasks = new Map<string, { answer: string } | { error: TaskError }>()
  const gone: TaskError = { code: 'cancelled', message: 'The task was cancelled.', effects: 'none' }
  const answer = async (request: TaskRequest<unknown>, reply?: FakeReply | FromPrompt) => {
    if (!reply)
      return {
        error: { code: 'unavailable', message: 'No reply is scripted.', effects: 'none' } as const,
      }
    if ('hang' in reply) return { error: await hang(request) }
    if ('error' in reply) return reply
    const text = 'from' in reply ? reply.from(request.prompt) : reply.answer
    const parsed = parseAnswer(text, request.schema)
    return parsed.ok
      ? { answer: text }
      : { error: { code: 'invalid_output', message: parsed.message, effects: 'none' } as const }
  }
  return {
    id: 'fake',
    calls,
    async status() {
      return {
        installed: true,
        launches: true,
        signedIn: true,
        version: null,
        capabilities: Capability.options,
      }
    },
    async start(request) {
      const { taskId } = request
      const task = tasks.get(taskId)
      if (task && 'answer' in task) return
      calls.push(request)
      const next = script.findIndex(
        ({ when }, at) => !used.has(at) && (when?.test(request.prompt) ?? true),
      )
      used.add(next)
      tasks.set(taskId, await answer(request, script[next]))
    },
    async check(taskId): Promise<TaskState> {
      const task = tasks.get(taskId) ?? { error: gone }
      return 'error' in task ? { state: 'failed', error: task.error } : { state: 'ready' }
    },
    async collect<T>(taskId: string, schema: z.ZodType<T>): Promise<TaskResult<T>> {
      const task = tasks.get(taskId) ?? { error: gone }
      const run = { taskId, provider: 'fake', model: null, startedAt: 0, durationMs: 0 }
      if ('error' in task)
        return { ok: false, error: task.error, run: { ...run, error: task.error.code } }
      const parsed = parseAnswer(task.answer, schema)
      if (!parsed.ok) throw new Error('A stored answer was checked before')
      return { ok: true, value: parsed.value, run: { ...run, error: null } }
    },
    async clear(taskId) {
      const task = tasks.get(taskId)
      if (task && 'answer' in task) tasks.delete(taskId)
    },
  }
}
