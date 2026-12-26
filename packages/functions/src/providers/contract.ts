import { z } from 'zod'

export const Capability = z.enum([
  'text',
  'connector.gmail.read',
  'connector.calendar.read',
  'connector.calendar.write',
  'connector.sheets.write',
  'notes.list',
  'notes.fetch',
  'browser.read',
  'browser.act',
  'lead.wake',
])

export const ErrorCode = z.enum([
  'signed_out',
  'quota',
  'timeout',
  'interrupted',
  'invalid_output',
  'needs_user',
  'unknown_outcome',
  'unavailable',
  'cancelled',
])

/** What can stop an assistant before a task is tried. Each has its own message and fix. */
export const Blocker = z.enum([
  'not_installed',
  'cannot_open',
  'signed_out',
  'no_plugin',
  'no_thread',
  'not_listening',
])

export type TaskRequest<T> = {
  taskId: string
  capability: z.infer<typeof Capability>
  prompt: string
  /** Must be synchronous: an async refinement or transform makes every answer invalid. */
  schema: z.ZodType<T>
  effort: 'medium' | 'high'
  tools: readonly string[]
  deadlineMs: number
  signal: AbortSignal
  /** The workflow run that waits for the answer. When it is over, the task is too. */
  runId?: string
}

export type TaskError = {
  code: z.infer<typeof ErrorCode>
  /** Safe to show and log. Never holds prompt or answer text. */
  message: string
  effects: 'none' | 'possible'
  /** Epoch milliseconds, when a quota reset time is known. */
  resumeAt?: number
}

export type RunRecord = {
  taskId: string
  provider: string
  model: string | null
  startedAt: number
  durationMs: number
  error: TaskError['code'] | null
}

export type TaskResult<T> =
  | { ok: true; value: T; run: RunRecord }
  | { ok: false; error: TaskError; run: RunRecord }

/** Where a started task is. It never holds the answer. */
export type TaskState =
  | { state: 'waiting' | 'running' | 'ready' }
  | { state: 'failed'; error: TaskError }

export type ProviderStatus = {
  installed: boolean
  launches: boolean
  signedIn: boolean
  version: string | null
  capabilities: readonly z.infer<typeof Capability>[]
  /** Only for a provider that collects its tasks instead of being started. */
  collector?: {
    signIn: 'confirmed' | 'not confirmed'
    pluginSeenAt: number | null
    threadSeenAt: number | null
    /** Why a waiting task may not be collected yet, for a person to read. */
    problem: string | null
  }
}

/**
 * A task is started, checked and collected in separate calls, so a workflow does the waiting.
 * A task that fails says so in `check` and `collect`; none of these calls throws for it.
 */
export interface Provider {
  readonly id: string
  status(signal: AbortSignal): Promise<ProviderStatus>
  /** What is known to be missing, found without starting anything. */
  blocker?(): Promise<z.infer<typeof Blocker> | null>
  /**
   * One attempt under the request's `taskId`. Starting a task again attaches to it while it is
   * open or its answer is not cleared; one that failed or was cleared is asked anew.
   */
  start<T>(request: TaskRequest<T>): Promise<void>
  check(taskId: string): Promise<TaskState>
  /** The checked answer, the same every time until `clear`. It ends an unfinished task. */
  collect<T>(taskId: string, schema: z.ZodType<T>): Promise<TaskResult<T>>
  /** Cancels an open task and deletes the text of any other. */
  clear(taskId: string): Promise<void>
}

export const changesOutside = (capability: z.infer<typeof Capability>): boolean =>
  capability === 'browser.act' ||
  capability === 'connector.calendar.write' ||
  capability === 'connector.sheets.write'
