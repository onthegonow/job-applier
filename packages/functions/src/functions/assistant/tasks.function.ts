import { pikkuSessionlessFunc } from '#pikku/function'
import { queueChange, queueVersion, taskQueue } from '../../providers/task-queue.js'
import {
  ClaimTaskInput,
  ClaimTaskOutput,
  ListTasksInput,
  ListTasksOutput,
  ReadTaskPartInput,
  ReadTaskPartOutput,
  ReleaseTaskInput,
  ReleaseTaskOutput,
  SubmitTaskInput,
  SubmitTaskOutput,
  WaitForTasksInput,
  WaitForTasksOutput,
} from './tasks.schemas.js'

export const listAssistantTasks = pikkuSessionlessFunc({
  description: 'List the IDs and kinds of waiting assistant tasks, never their content.',
  auth: false,
  input: ListTasksInput,
  output: ListTasksOutput,
  func: async ({ kysely }) => {
    const queue = taskQueue(kysely)
    await queue.seen('plugin')
    return { tasks: await queue.waiting() }
  },
})

export const claimAssistantTask = pikkuSessionlessFunc({
  description: 'Give one waiting task and a one-time claim token to one worker.',
  auth: false,
  input: ClaimTaskInput,
  output: ClaimTaskOutput,
  func: async ({ kysely }, { taskId, sessionId }) => ({
    claim: await taskQueue(kysely).claim(taskId, sessionId),
  }),
})

export const readAssistantTaskPart = pikkuSessionlessFunc({
  description: 'Give the next part of a claimed prompt that is too long for one tool result.',
  auth: false,
  input: ReadTaskPartInput,
  output: ReadTaskPartOutput,
  func: async ({ kysely }, { taskId, claimToken, part }) => ({
    next: await taskQueue(kysely).readPart(taskId, claimToken, part),
  }),
})

export const submitAssistantTask = pikkuSessionlessFunc({
  description: 'Check and store the answer to a claimed task. One rejected answer may be repaired.',
  auth: false,
  input: SubmitTaskInput,
  output: SubmitTaskOutput,
  func: async ({ kysely }, { taskId, claimToken, answer }) =>
    taskQueue(kysely).submit(taskId, claimToken, answer),
})

export const releaseAssistantTask = pikkuSessionlessFunc({
  description: 'Give up a claimed task, so it waits again or fails with the reason.',
  auth: false,
  input: ReleaseTaskInput,
  output: ReleaseTaskOutput,
  func: async ({ kysely }, { taskId, claimToken, reason }) => ({
    released: await taskQueue(kysely).release(taskId, claimToken, reason),
  }),
})

// Another process can add a task without waking this one.
const recheckMs = 2000

export const waitForAssistantTasks = pikkuSessionlessFunc({
  description: 'Hold the chosen thread’s waiter until there is work to announce or time runs out.',
  auth: false,
  input: WaitForTasksInput,
  output: WaitForTasksOutput,
  func: async ({ kysely }, { repeat, waitMs }) => {
    const queue = taskQueue(kysely)
    await queue.seen('plugin')
    await queue.seen('thread')
    const end = Date.now() + waitMs
    for (;;) {
      const since = queueVersion()
      const waiting = await queue.announce(repeat)
      const left = end - Date.now()
      if (waiting || left <= 0) return { waiting }
      await queueChange(since, Math.min(left, recheckMs))
    }
  },
})
