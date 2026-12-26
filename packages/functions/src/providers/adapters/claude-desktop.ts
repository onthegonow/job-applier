import { getSingletonServices } from '@pikku/core/state'
import type { Kysely } from 'kysely'
import { z } from 'zod'
import type { DB } from '#job-db/schema.gen.js'
import { macAppVersion, previewCopy } from '../../job-applier/storage.js'
import {
  ErrorCode,
  type Provider,
  type ProviderStatus,
  type TaskError,
  type TaskRequest,
  type TaskResult,
} from '../contract.js'
import { parseAnswer } from '../parse-answer.js'
import { assistantAccess, chosenThread } from '../task-access.js'
import { queueChange, queueVersion, taskQueue, type TaskQueue } from '../task-queue.js'

const messages: Record<TaskError['code'], string> = {
  signed_out: 'Sign in to the Claude app to continue.',
  quota: 'The Claude usage limit is reached.',
  timeout: 'The task took too long.',
  interrupted: 'Claude stopped before finishing.',
  invalid_output: 'The answer was not valid JSON.',
  needs_user: 'Claude needs your input to finish this.',
  unknown_outcome: 'The outcome is not known.',
  unavailable: 'Claude cannot do this task yet.',
  cancelled: 'The task was cancelled.',
}

// A worker has only the three task tools, so a text task has no effects outside the queue.
const taskError = (code: TaskError['code'], message = messages[code]): TaskError => ({
  code,
  message,
  effects: 'none',
})

// Another process can change a row without waking this one.
const recheckMs = 2000
// The waiter calls in every few seconds, so a longer silence means it is not running.
const listeningMs = 90_000

/** Waits for the answer, however long the task stays unclaimed. */
async function collect(
  queue: TaskQueue,
  { taskId, signal }: TaskRequest<unknown>,
): Promise<{ answer: string } | { error: TaskError }> {
  for (;;) {
    const since = queueVersion()
    if (signal.aborted) {
      await queue.cancel(taskId)
      return { error: taskError('cancelled') }
    }
    const task = await queue.read(taskId)
    if (task?.state === 'answered') {
      const answer = await queue.take(taskId)
      return answer === null ? { error: taskError('interrupted') } : { answer }
    }
    if (task?.state === 'failed') {
      const code = ErrorCode.safeParse(task.errorCode).data ?? 'interrupted'
      return { error: taskError(code, task.errorMessage ?? undefined) }
    }
    if (!task || task.state === 'cancelled') return { error: taskError('cancelled') }
    let wait = recheckMs
    if (task.claimHash && task.claimMs !== null) {
      const left = task.claimMs + task.deadlineMs - Date.now()
      if (left <= 0) {
        // Read again: either this ended the claim or an answer came in first.
        await queue.fail(taskId, task.claimHash, 'timeout')
        continue
      }
      wait = Math.min(wait, left)
    }
    await queueChange(since, wait, signal)
  }
}

type Deps = {
  kysely?: Kysely<DB>
  /** The desktop app's bundle. */
  app?: string
}

export function claudeDesktopProvider({
  kysely,
  app = '/Applications/Claude.app',
}: Deps = {}): Provider {
  // Read on use: the app's services do not exist yet when a provider is created.
  const openQueue = () =>
    taskQueue(kysely ?? (getSingletonServices() as unknown as { kysely: Kysely<DB> }).kysely)

  return {
    id: 'claude',

    async check(): Promise<ProviderStatus> {
      const queue = openQueue()
      if (!previewCopy()) assistantAccess()
      const version = await macAppVersion(app)
      const installed = version !== null
      const signedIn = await queue.signInConfirmed()
      const { plugin, thread } = await queue.lastSeen()
      const problem = () => {
        if (!installed) return 'The Claude app is not installed.'
        if (plugin === null) return 'The Job Applier plugin has not connected from Claude yet.'
        if (!chosenThread()) return 'Choose the main Claude thread for Job Applier.'
        if (thread === null || Date.now() - thread > listeningMs)
          return 'The main Claude thread is busy or not listening. Send it a message to start it again.'
        return null
      }
      return {
        installed,
        // Job Applier never starts the app, so this only says that it can be opened.
        launches: installed,
        signedIn,
        version,
        capabilities: installed ? ['text'] : [],
        collector: {
          signIn: signedIn ? 'confirmed' : 'not confirmed',
          pluginSeenAt: plugin,
          threadSeenAt: thread,
          problem: problem(),
        },
      }
    },

    async run<T>(request: TaskRequest<T>): Promise<TaskResult<T>> {
      const startedAt = Date.now()
      const record = (error: TaskError['code'] | null) => ({
        taskId: request.taskId,
        provider: 'claude',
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
      if (request.capability !== 'text' || previewCopy()) return failed(taskError('unavailable'))
      if (request.signal.aborted) return failed(taskError('cancelled'))
      try {
        const queue = openQueue()
        assistantAccess()
        await queue.offer({
          taskId: request.taskId,
          kind: request.capability,
          prompt: request.prompt,
          schema: z.toJSONSchema(request.schema, { io: 'input', unrepresentable: 'any' }),
          deadlineMs: request.deadlineMs,
        })
        const collected = await collect(queue, request)
        if ('error' in collected) return failed(collected.error)
        const parsed = parseAnswer(collected.answer, request.schema)
        return parsed.ok
          ? { ok: true, value: parsed.value, run: record(null) }
          : failed(taskError('invalid_output', parsed.message))
      } catch {
        // The cause can hold task text, so it is dropped.
        return failed(taskError(request.signal.aborted ? 'cancelled' : 'interrupted'))
      }
    },
  }
}
