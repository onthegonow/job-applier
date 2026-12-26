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

export interface Provider {
  readonly id: string
  check(signal: AbortSignal): Promise<ProviderStatus>
  /** One attempt. Failures resolve as `ok: false`; the retry owner decides what follows. */
  run<T>(request: TaskRequest<T>): Promise<TaskResult<T>>
}

export const changesOutside = (capability: z.infer<typeof Capability>): boolean =>
  capability === 'browser.act' ||
  capability === 'connector.calendar.write' ||
  capability === 'connector.sheets.write'
