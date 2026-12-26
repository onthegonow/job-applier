import {
  Capability,
  type Provider,
  type TaskError,
  type TaskRequest,
  type TaskResult,
} from '../../src/providers/contract.js'
import { parseAnswer } from '../../src/providers/parse-answer.js'

export type FakeReply = { answer: string } | { error: TaskError } | { hang: true }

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

/** Answers each `run` with the next scripted reply. */
export function fakeProvider(
  script: readonly FakeReply[],
): Provider & { calls: TaskRequest<unknown>[] } {
  const calls: TaskRequest<unknown>[] = []
  return {
    id: 'fake',
    calls,
    async check() {
      return {
        installed: true,
        launches: true,
        signedIn: true,
        version: null,
        capabilities: Capability.options,
      }
    },
    async run<T>(request: TaskRequest<T>): Promise<TaskResult<T>> {
      const startedAt = Date.now()
      const reply = script[calls.length]
      calls.push(request)
      const record = (error: TaskError['code'] | null) => ({
        taskId: request.taskId,
        provider: 'fake',
        model: null,
        startedAt,
        durationMs: Date.now() - startedAt,
        error,
      })
      const failed = (error: TaskError): TaskResult<T> => ({
        ok: false,
        error,
        run: record(error.code),
      })

      if (!reply) {
        return failed({ code: 'unavailable', message: 'No reply is scripted.', effects: 'none' })
      }
      if ('error' in reply) return failed(reply.error)
      if ('hang' in reply) return failed(await hang(request))
      const parsed = parseAnswer(reply.answer, request.schema)
      return parsed.ok
        ? { ok: true, value: parsed.value, run: record(null) }
        : failed({ code: 'invalid_output', message: parsed.message, effects: 'none' })
    },
  }
}
