import { z } from 'zod'
import { ErrorCode } from '../../providers/contract.js'

/** All that a workflow keeps of a text task between its steps. */
export const StartedTextTask = z.object({ taskId: z.string(), provider: z.string() })

export const TextTaskProgress = z.object({
  done: z.boolean(),
  state: z.enum(['waiting', 'running', 'ready', 'failed']),
  code: ErrorCode.nullable(),
})

export const TextCheckInput = z.object({
  /** A provider ID. Without one, the provider in use is checked. */
  provider: z.string().max(50).optional(),
})
export const TextCheckResult = z.object({ correct: z.boolean() })
export const TextCheckRun = z.object({ runId: z.string() })
