import type { z } from 'zod'
import { ErrorCode, type Provider, type TaskError, type TaskState } from './contract.js'
import { parseAnswer } from './parse-answer.js'
import type { TaskQueue } from './task-queue.js'

type Row = NonNullable<Awaited<ReturnType<TaskQueue['read']>>>

/** Checking, collecting and clearing a stored task, the same for every provider. */
export function storedTask(
  queue: TaskQueue,
  provider: string,
  messages: Record<TaskError['code'], string>,
): Pick<Provider, 'check' | 'collect' | 'clear'> {
  const taskError = (code: TaskError['code'], message = messages[code]): TaskError => ({
    code,
    message,
    effects: 'none',
  })

  function stateOf(row: Row | undefined): TaskState {
    if (row?.state === 'waiting') return { state: 'waiting' }
    if (row?.state === 'claimed') return { state: 'running' }
    if (row?.state === 'answered' && row.answer !== null) return { state: 'ready' }
    if (row?.state !== 'failed') {
      const error = taskError('cancelled')
      // Taken before it was cancelled, or done and cleared: something may have happened.
      if (row?.singleClaim && row.claims) error.effects = 'possible'
      return { state: 'failed', error }
    }
    const code = ErrorCode.safeParse(row.errorCode).data ?? 'interrupted'
    const error = taskError(code, row.errorMessage ?? undefined)
    if (row.errorEffects === 'possible') error.effects = 'possible'
    if (row.resumeMs !== null) error.resumeAt = row.resumeMs
    return { state: 'failed', error }
  }

  return {
    check: async (taskId) => stateOf(await queue.read(taskId)),

    async collect<T>(taskId: string, schema: z.ZodType<T>) {
      await queue.giveUp(taskId)
      const row = await queue.read(taskId)
      const state = stateOf(row)
      const startedAt = row?.createdMs ?? Date.now()
      const run = {
        taskId,
        provider,
        model: null,
        startedAt,
        durationMs: (row?.updatedMs ?? startedAt) - startedAt,
      }
      const failed = (error: TaskError) => ({
        ok: false as const,
        error,
        run: { ...run, error: error.code },
      })
      if (state.state === 'failed') return failed(state.error)
      // The schema can hold a rule that JSON Schema could not carry to the worker.
      const parsed = parseAnswer(row?.answer ?? '', schema)
      return parsed.ok
        ? {
            ok: true as const,
            value: parsed.value,
            remarks: parsed.remarks,
            run: { ...run, error: null },
          }
        : failed(taskError('invalid_output', parsed.message))
    },

    clear: (taskId) => queue.clear(taskId),
  }
}
