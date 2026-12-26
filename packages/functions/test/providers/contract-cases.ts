import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { z } from 'zod'
import type { Provider, TaskError, TaskRequest, TaskResult } from '../../src/providers/contract.js'
import type { FakeReply } from './fake-provider.js'

const schema = z.object({ ok: z.boolean() })
type Answer = z.infer<typeof schema>

const request = (changes: Partial<TaskRequest<Answer>> = {}): TaskRequest<Answer> => ({
  taskId: 'contract-task',
  capability: 'text',
  prompt: 'Reply with JSON that says whether this synthetic check is ok.',
  schema,
  effort: 'medium',
  tools: [],
  deadlineMs: 10_000,
  signal: new AbortController().signal,
  ...changes,
})

/** One task from start to finish. The workflow does the waiting in the app. */
export async function complete<T>(
  provider: Provider,
  request: TaskRequest<T>,
): Promise<TaskResult<T>> {
  const stop = () => void provider.clear(request.taskId)
  request.signal.addEventListener('abort', stop, { once: true })
  await provider.start(request)
  while (/waiting|running/.test((await provider.check(request.taskId)).state)) await sleep(5)
  return provider.collect(request.taskId, request.schema)
}

/** Every case goes through here, so each one also proves that a failed task never rejects. */
async function run(provider: Provider, task = request()): Promise<TaskResult<Answer>> {
  try {
    return await complete(provider, task)
  } catch {
    return assert.fail('a failed task must resolve, never reject')
  }
}

function failure(provider: Provider, result: TaskResult<Answer>): TaskError {
  if (result.ok) assert.fail('expected the run to fail')
  assert.equal(result.run.error, result.error.code)
  assert.equal(result.run.provider, provider.id)
  assert.ok(!result.error.message.includes(request().prompt))
  return result.error
}

/** `make` returns a provider whose next turn behaves as `reply` describes. */
export function contractCases(name: string, make: (reply: FakeReply) => Promise<Provider>): void {
  void test(`${name}: a valid answer is returned`, async () => {
    const result = await run(await make({ answer: '{"ok":true}' }))
    assert.ok(result.ok)
    assert.deepEqual(result.value, { ok: true })
    assert.equal(result.run.taskId, 'contract-task')
    assert.equal(result.run.error, null)
  })

  void test(`${name}: a fenced answer is accepted`, async () => {
    const result = await run(await make({ answer: '```json\n{"ok":true}\n```' }))
    assert.ok(result.ok)
    assert.deepEqual(result.value, { ok: true })
  })

  void test(`${name}: a wrong shape is invalid output and is not quoted`, async () => {
    const provider = await make({ answer: '{"ok":"yes"}' })
    const error = failure(provider, await run(provider))
    assert.equal(error.code, 'invalid_output')
    assert.doesNotMatch(error.message, /yes/)
  })

  void test(`${name}: text that is not JSON is invalid output`, async () => {
    const provider = await make({ answer: 'Sure! Here it is' })
    const error = failure(provider, await run(provider))
    assert.equal(error.code, 'invalid_output')
    assert.doesNotMatch(error.message, /Sure/)
  })

  void test(`${name}: a turn that passes its deadline times out`, { timeout: 5000 }, async () => {
    const provider = await make({ hang: true })
    const started = Date.now()
    const error = failure(provider, await run(provider, request({ deadlineMs: 50 })))
    assert.equal(error.code, 'timeout')
    assert.ok(Date.now() - started < 2000)
  })

  void test(`${name}: an aborted turn is cancelled`, { timeout: 5000 }, async (t) => {
    const provider = await make({ hang: true })
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 20)
    t.after(() => clearTimeout(timer))
    const started = Date.now()
    const error = failure(provider, await run(provider, request({ signal: controller.signal })))
    assert.equal(error.code, 'cancelled')
    assert.ok(Date.now() - started < 2000)
  })

  void test(`${name}: signed out is reported`, async () => {
    const reply = { code: 'signed_out', message: 'Sign in to continue.', effects: 'none' } as const
    const provider = await make({ error: reply })
    const result = await run(provider)
    const error = failure(provider, result)
    assert.equal(error.code, 'signed_out')
    assert.equal(error.effects, 'none')
    assert.ok(error.message.length > 0)
    assert.equal(result.run.error, 'signed_out')
  })

  void test(`${name}: an answer can be collected again until it is cleared`, async () => {
    const provider = await make({ answer: '{"ok":true}' })
    const first = await run(provider)
    assert.deepEqual(await provider.collect('contract-task', schema), first)
    await provider.clear('contract-task')
    assert.ok(!(await provider.collect('contract-task', schema)).ok)
    await provider.clear('contract-task')
  })

  void test(`${name}: a repeated start attaches to the task it already started`, async () => {
    const provider = await make({ answer: '{"ok":true}' })
    assert.ok((await run(provider)).ok)
    await provider.start(request({ prompt: 'must not be asked' }))
    assert.deepEqual(await provider.check('contract-task'), { state: 'ready' })
  })

  void test(`${name}: an unknown task is reported, not waited for`, async () => {
    const state = await (await make({ hang: true })).check('never-started')
    assert.equal(state.state === 'failed' && state.error.code, 'cancelled')
  })
}
