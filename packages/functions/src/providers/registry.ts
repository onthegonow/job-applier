import { randomUUID } from 'node:crypto'
import type { z } from 'zod'
import { textProvider } from './adapters/index.js'
import type { Capability, Provider, TaskError, TaskRequest } from './contract.js'
import { nextStep } from './policy.js'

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

// One provider so far. It answers `unavailable` for what it cannot do.
export async function providerFor(_capability: z.infer<typeof Capability>): Promise<Provider> {
  return replacement ?? textProvider
}

/**
 * One attempt, plus at most one repair of invalid output within the same deadline.
 * It never retries: the workflow step that calls it does.
 */
export async function runTask<T>(
  request: Omit<TaskRequest<T>, 'taskId'> & { taskId?: string },
): Promise<T> {
  const task = { ...request, taskId: request.taskId ?? randomUUID() }
  const provider = await providerFor(task.capability)
  const startedAt = Date.now()
  let result = await provider.run(task)
  if (!result.ok) {
    const { capability } = task
    const next = nextStep(result.error, { capability, attempt: 1, repaired: false })
    const deadlineMs = task.deadlineMs - (Date.now() - startedAt)
    if (next.do === 'repair' && deadlineMs > 0) {
      // The message names fields and codes only, never the rejected answer.
      const prompt = `${task.prompt}\n\nYour previous answer was rejected. ${result.error.message}\nReturn only the corrected JSON.`
      result = await provider.run({ ...task, prompt, deadlineMs })
    }
  }
  if (result.ok) return result.value
  throw new ProviderError(result.error)
}
