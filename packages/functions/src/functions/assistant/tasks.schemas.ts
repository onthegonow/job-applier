import { z } from 'zod'
import { ReleaseReason, SubmitOutcome } from '../../providers/task-queue.js'

const TaskId = z.string().min(1).max(200)
const ClaimToken = z.string().min(1).max(100)

export const ListTasksInput = z.object({})
export const ListTasksOutput = z.object({
  tasks: z.array(z.object({ taskId: z.string(), kind: z.string() })),
})
export const ClaimTaskInput = z.object({ taskId: TaskId, sessionId: z.string().min(1).max(100) })
const Part = { part: z.number(), parts: z.number(), prompt: z.string() }
export const ClaimTaskOutput = z.object({
  claim: z
    .object({
      claimToken: z.string(),
      ...Part,
      schema: z.record(z.string(), z.unknown()),
      deadlineMs: z.number(),
    })
    .nullable(),
})
export const ReadTaskPartInput = z.object({
  taskId: TaskId,
  claimToken: ClaimToken,
  part: z.number().int().min(2),
})
export const ReadTaskPartOutput = z.object({ next: z.object(Part).nullable() })
export const SubmitTaskInput = z.object({
  taskId: TaskId,
  claimToken: ClaimToken,
  answer: z.string(),
})
export const SubmitTaskOutput = SubmitOutcome
export const ReleaseTaskInput = z.object({
  taskId: TaskId,
  claimToken: ClaimToken,
  reason: ReleaseReason,
})
export const ReleaseTaskOutput = z.object({ released: z.boolean() })
export const WaitForTasksInput = z.object({
  /** Announce waiting tasks again: a restarted thread has lost the notice. */
  repeat: z.boolean(),
  /** The longest the waiter would wait for a reply. The reply comes at once. */
  waitMs: z.number().int().min(0).max(8000),
})
export const WaitForTasksOutput = z.object({ waiting: z.number() })
