import { randomUUID } from 'node:crypto'
import type { Kysely } from 'kysely'
import type { z } from 'zod'
import type { DB } from '#job-db/schema.gen.js'
import { textProviders } from './adapters/index.js'
import type { Capability, Provider, TaskError, TaskRequest, TaskState } from './contract.js'
import { nextStep } from './policy.js'
import { answerRules, type Remark } from './remarks.js'
import { activeAssistant, textRefusal } from './settings.js'
import { taskQueue } from './task-queue.js'

/**
 * A failed task. Pikku stores a step error's name, message and `code`, so those
 * survive a workflow step; `error.effects` and `error.resumeAt` do not.
 */
export class ProviderError extends Error {
  override name = 'ProviderError'
  readonly code: TaskError['code']
  constructor(readonly error: TaskError) {
    super(error.message)
    this.code = error.code
  }
}

let replacement: Provider | null = null
export function setProviderForTests(provider: Provider | null): void {
  replacement = provider
}

/** The person's provider, or the one that `id` names: a task ends where it began. */
export async function providerFor(
  kysely: Kysely<DB>,
  _capability: z.infer<typeof Capability>,
  id?: string,
): Promise<Provider> {
  if (replacement) return replacement
  const wanted = id ?? chosenProvider()
  const provider = textProviders(kysely).find((each) => each.id === wanted)
  if (provider) return provider
  const message = 'This assistant is not available.'
  throw new ProviderError({ code: 'unavailable', message, effects: 'none' })
}

/** The provider that new text work goes to. It throws when none is chosen or it is gone. */
export function chosenProvider(): string {
  if (replacement) return replacement.id
  const message = textRefusal()
  if (message) throw new ProviderError({ code: 'unavailable', message, effects: 'none' })
  return activeAssistant()!.id
}

/** The provider this task belongs to: the one recorded for it, or else the person's choice. */
export async function pinnedProvider(kysely: Kysely<DB>, taskId: string): Promise<string> {
  const queue = taskQueue(kysely)
  return (await queue.read(taskId))?.provider ?? queue.pin(taskId, chosenProvider())
}

/** What a workflow keeps between its steps. The prompt and the answer never go there. */
export type StartedTask = { taskId: string; provider: string }

/**
 * Starts a task under its key, with at most one repair of invalid output in the same deadline.
 * It throws only a failure worth repeating, and only the first time. Any other failure, and the
 * second one, is found by the check that follows. So the step's `retries` can be many, for the
 * restarts of the app that cut it off, without asking a failing assistant as often.
 */
export async function startTask<T>(
  kysely: Kysely<DB>,
  asked: TaskRequest<T>,
  id?: string,
): Promise<StartedTask> {
  const { taskId, capability } = asked
  const request = { ...asked, prompt: `${answerRules(capability)}\n\n${asked.prompt}` }
  const provider = await providerFor(kysely, capability, id)
  const worthRepeating = (task: TaskState) =>
    task.state === 'failed' &&
    nextStep(task.error, { capability, attempt: 1, repaired: true }).do === 'retry'
  const repeated = worthRepeating(await provider.check(taskId))
  const startedAt = Date.now()
  await provider.start(request)
  let task = await provider.check(taskId)
  if (task.state === 'failed') {
    const next = nextStep(task.error, { capability, attempt: 1, repaired: false })
    const deadlineMs = request.deadlineMs - (Date.now() - startedAt)
    if (next.do === 'repair' && deadlineMs > 0) {
      // The message names fields and codes only, never the rejected answer.
      const prompt = `${request.prompt}\n\nYour previous answer was rejected. ${task.error.message}\nReturn only the corrected JSON.`
      await provider.start({ ...request, prompt, deadlineMs })
      task = await provider.check(taskId)
    }
  }
  if (task.state === 'failed' && !repeated && worthRepeating(task))
    throw new ProviderError(task.error)
  return { taskId, provider: provider.id }
}

export async function checkTask(
  kysely: Kysely<DB>,
  { taskId, provider }: StartedTask,
): Promise<TaskState> {
  return (await providerFor(kysely, 'text', provider)).check(taskId)
}

/** The checked answer. It can be collected again until `clearTask`, so saving it can repeat. */
export async function collectTask<T>(
  kysely: Kysely<DB>,
  { taskId, provider }: StartedTask,
  schema: z.ZodType<T>,
): Promise<T> {
  return (await collectWithRemarks(kysely, { taskId, provider }, schema)).value
}

/** For work in a form or a message, whose remarks its own workflow keeps. The queue keeps all others. */
export async function collectWithRemarks<T>(
  kysely: Kysely<DB>,
  { taskId, provider }: StartedTask,
  schema: z.ZodType<T>,
): Promise<{ value: T; remarks: Remark[] }> {
  const result = await (await providerFor(kysely, 'text', provider)).collect(taskId, schema)
  if (result.ok) return result
  throw new ProviderError(result.error)
}

export async function clearTask(kysely: Kysely<DB>, { taskId, provider }: StartedTask) {
  await (await providerFor(kysely, 'text', provider)).clear(taskId)
}

/**
 * A whole task in one call, for a provider that finishes it in `start`. One that collects its
 * tasks needs a workflow to wait for it. It never retries: the step that calls it does.
 */
export async function runTask<T>(
  kysely: Kysely<DB>,
  request: Omit<TaskRequest<T>, 'taskId'> & { taskId?: string },
  id?: string,
): Promise<T> {
  const task = { ...request, taskId: request.taskId ?? randomUUID() }
  const started = await startTask(kysely, task, id)
  try {
    const { state } = await checkTask(kysely, started)
    if (state === 'waiting' || state === 'running') {
      const message = 'This assistant answers later, so the task needs a workflow.'
      throw new ProviderError({ code: 'unavailable', message, effects: 'none' })
    }
    return await collectTask(kysely, started, task.schema)
  } finally {
    await clearTask(kysely, started)
  }
}
