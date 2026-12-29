import { z } from 'zod'
import { ErrorCode } from '../../providers/contract.js'

/** All that a workflow keeps of a text task between its steps. */
export const StartedTextTask = z.object({ taskId: z.string(), provider: z.string() })

/** `within` is a Pikku duration, such as `10min`. Left out, the wait outlasts a closed assistant. */
export const WaitedTextTask = StartedTextTask.extend({ within: z.string().optional() })
export const TextTaskBackup = z.object({
  task: StartedTextTask,
  /** The run that waits at the gate. */
  runId: z.string(),
  within: z.string(),
})

export const TextTaskProgress = z.object({
  done: z.boolean(),
  state: z.enum(['waiting', 'running', 'ready', 'failed']),
  code: ErrorCode.nullable(),
  /** Which browser had it last. Null for work without one. */
  browser: z.enum(['background', 'person']).nullable(),
})

/** `once` is work that changes something outside, so it is asked in a step that never repeats. */
export const BrowserReady = z.object({ ready: z.boolean(), once: z.boolean() })

/** Says only that the task ended. How it ended is in the task. */
export const TaskEnded = z.object({ ended: z.literal(true) })

/** `wait` is a Pikku duration, such as `3660s`. `rounds` numbers the times to ask again. */
export const UsageLimit = z.object({
  limited: z.boolean(),
  wait: z.string(),
  rounds: z.array(z.number()),
})

export const TextCheckInput = z.object({
  /** A provider ID. Without one, the provider in use is checked. */
  provider: z.string().max(50).optional(),
})
export const TextCheckResult = z.object({ correct: z.boolean() })
export const TextCheckRun = z.object({ runId: z.string() })
