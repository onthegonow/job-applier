import type { JSONValue } from '@pikku/core/utils'
import { z } from 'zod'
import { ConflictError } from '#pikku/error'
import { pikkuSessionlessFunc } from '#pikku/function'
import { readBinding } from '../../job-applier/lead-feed.js'
import { isPaused } from '../../job-applier/pause.js'
import { shareTaskBrowser } from '../../job-applier/use-browser.js'
import { kindsFor } from '../../providers/worker-kinds.js'
import { Blocked } from '../../providers/contract.js'
import { answerStep, StepHandlerName } from '../../providers/task-steps.js'
import { whatWaits } from '../../providers/main-thread.js'
import { taskQueue } from '../../providers/task-queue.js'
import { tellWaiters } from '../../providers/task-waiters.js'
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
  TaskStepInput,
  TaskStepOutput,
  WaitForTasksInput,
  WaitForTasksOutput,
} from '../../schemas/assistant/tasks.schemas.js'

export const listAssistantTasks = pikkuSessionlessFunc({
  description: 'List the IDs and kinds of waiting assistant tasks, never their content.',
  auth: false,
  input: ListTasksInput,
  output: ListTasksOutput,
  func: async ({ kysely }) => {
    const queue = taskQueue(kysely)
    return { tasks: (await isPaused({ kysely })) ? [] : await queue.waiting() }
  },
})

export const claimAssistantTask = pikkuSessionlessFunc({
  description: 'Give one waiting task and a one-time claim token to one worker.',
  auth: false,
  input: ClaimTaskInput,
  output: ClaimTaskOutput,
  func: async ({ kysely }, { taskId, sessionId, worker }) => {
    // A claim starts work, so while work is paused the task keeps waiting unclaimed.
    if (await isPaused({ kysely })) return { claim: null }
    const claim = await taskQueue(kysely).claim(taskId, sessionId, kindsFor(worker))
    if (claim) await shareTaskBrowser(kysely)
    return { claim }
  },
})

export const answerAssistantTaskStep = pikkuSessionlessFunc({
  description: 'Answer a worker that asks for leave while it works, and renew its claim.',
  auth: false,
  input: TaskStepInput,
  output: TaskStepOutput,
  func: async (
    { kysely, catalogSheets, backgroundBrowser, content, workflowService, logger },
    { taskId, claimToken, name, input },
  ) => {
    const step = await taskQueue(kysely).step(taskId, claimToken)
    if (!step) return { live: false, answer: null }
    const handler = StepHandlerName.parse(step.handler)
    // In the person's browser these calls release what is entered. The app's own marks each act.
    if (handler !== 'browser') await taskQueue(kysely).startedWork(taskId)
    try {
      const services = { kysely, catalogSheets, backgroundBrowser, content, logger }
      const answer = await answerStep(services, { ...step, handler }, { name, input })
      // The task may have ended here, to go on in the other browser.
      if (z.looseObject({ stop: z.literal(true) }).safeParse(answer).success)
        await tellWaiters({ kysely, workflowService, logger })
      return { live: true, answer: answer as JSONValue }
    } catch (error) {
      const { data } = Blocked.shape.blocked.safeParse((error as Error).message)
      if (data) return { live: true, answer: { stop: true, blocked: data } }
      // The reason could quote what the worker sent, so it stays here.
      throw new ConflictError('This call was not accepted.')
    }
  },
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
  func: async ({ kysely, workflowService, logger }, { taskId, claimToken, answer }) => {
    const outcome = await taskQueue(kysely).submit(taskId, claimToken, answer)
    await shareTaskBrowser(kysely)
    await tellWaiters({ kysely, workflowService, logger })
    return outcome
  },
})

export const releaseAssistantTask = pikkuSessionlessFunc({
  description: 'Give up a claimed task, so it waits again or fails with the reason.',
  auth: false,
  input: ReleaseTaskInput,
  output: ReleaseTaskOutput,
  func: async ({ kysely, workflowService, logger }, { taskId, claimToken, reason }) => {
    const released = await taskQueue(kysely).release(taskId, claimToken, reason)
    await shareTaskBrowser(kysely)
    await tellWaiters({ kysely, workflowService, logger })
    return { released }
  },
})

export const waitForAssistantTasks = pikkuSessionlessFunc({
  description: 'Say how many tasks wait and are not announced yet. The plugin’s waiter asks again.',
  auth: false,
  input: WaitForTasksInput,
  output: WaitForTasksOutput,
  func: async ({ kysely, workflowService, logger }, { session, repeat }) => {
    const main = await readBinding(kysely)
    if (main?.thread !== session) return { chosen: false, waiting: 0 }
    const queue = taskQueue(kysely)
    await queue.listening()
    const { tasks: waiting } = await whatWaits(kysely, main, repeat)
    // Looking also ends tasks whose worker went silent.
    await shareTaskBrowser(kysely)
    await tellWaiters({ kysely, workflowService, logger })
    return { chosen: true, waiting }
  },
})
