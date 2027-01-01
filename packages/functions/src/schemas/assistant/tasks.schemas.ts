import { z } from 'zod'
import { Json } from '../../lib/json.js'
import { RemarkKind } from '../../providers/remarks.js'
import { ReleaseReason, SubmitOutcome } from '../../providers/task-queue.js'

const TaskId = z.string().min(1).max(200)
const ClaimToken = z.string().min(1).max(100)

export const ListTasksInput = z.object({})
export const ListTasksOutput = z.object({
  tasks: z.array(z.object({ taskId: z.string(), kind: z.string() })),
  /** What the main thread does besides, while it has not read the news for the person. */
  next: z.string().optional(),
})
export const ClaimTaskInput = z.object({
  taskId: TaskId,
  sessionId: z.string().min(1).max(100),
  /** The plugin's agent that asks, once its own guard has seen it. */
  worker: z.string().max(100).optional(),
})
const Part = { part: z.number(), parts: z.number(), prompt: z.string() }
export const ClaimTaskOutput = z.object({
  claim: z
    .object({
      claimToken: z.string(),
      ...Part,
      schema: z.record(z.string(), Json),
      deadlineMs: z.number(),
    })
    .nullable(),
})
export const TaskStepInput = z.object({
  taskId: TaskId,
  claimToken: ClaimToken,
  name: z.string().min(1).max(100),
  input: z.record(z.string(), Json),
})
/** `live` is false when the claim is over, or the prompt was not all read. */
export const TaskStepOutput = z.object({ live: z.boolean(), answer: Json })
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
export const ReadRemarksInput = z.object({})
/** What assistants noticed beside their answers. Untrusted text, for a person to read only. */
export const ReadRemarksOutput = z.object({
  remarks: z.array(
    z.object({
      key: z.string(),
      /** The task it came with. For a request of a job that is the request's ID. */
      taskId: z.string(),
      jobId: z.string().nullable(),
      kind: RemarkKind,
      text: z.string(),
      at: z.number(),
    }),
  ),
})
export const WaitForTasksInput = z.object({
  /** The thread that waits, as its assistant names it. */
  session: z.string().max(100),
  /** Announce waiting tasks again: a restarted thread has lost the notice. */
  repeat: z.boolean(),
  /** The longest the waiter would wait for a reply. The reply comes at once. */
  waitMs: z.number().int().min(0).max(8000),
})
export const WaitForTasksOutput = z.object({
  /** False when this is not the main thread, so the waiter leaves. */
  chosen: z.boolean(),
  /** Tasks, and one more for a notice. */
  waiting: z.number(),
  /** What the waiter prints to wake the thread, with the words of the app’s notifications. */
  notice: z.string().nullable(),
})
