import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { z } from 'zod'
import {
  ProviderError,
  providerFor,
  runTask as runTaskWith,
  setProviderForTests,
} from '../../src/providers/registry.js'
import { chatGptApp } from '../../src/providers/adapters/apps.js'
import { setMachineForTests } from '../../src/providers/detect.js'
import { taskQueue } from '../../src/providers/task-queue.js'
import { freshDatabase as database } from '../lib/fixtures/synthetic.js'
import { fakeProvider, type FakeReply } from './fake-provider.js'

const db = await database()
after(() => db.destroy())
const runTask = (task: Parameters<typeof runTaskWith>[1]) => runTaskWith(db, task)

const request = () => ({
  capability: 'text' as const,
  prompt: 'synthetic prompt',
  schema: z.object({ count: z.number() }),
  effort: 'medium' as const,
  tools: [],
  deadlineMs: 10_000,
  signal: new AbortController().signal,
})

function use(t: { after: (fn: () => void) => void }, script: FakeReply[]) {
  const provider = fakeProvider(script)
  setProviderForTests(provider)
  t.after(() => setProviderForTests(null))
  return provider
}

const rejected = { answer: '{"count":"private-earlier-answer"}' }

void test('the only installed provider is used until a test replaces it', async (t) => {
  const { override } = chatGptApp
  setMachineForTests({ env: { [override]: '/app' }, home: '', exists: () => true })
  t.after(() => setMachineForTests(null))
  assert.equal((await providerFor(db, 'text')).id, 'codex')
  use(t, [])
  assert.equal((await providerFor(db, 'text')).id, 'fake')
  setProviderForTests(null)
  assert.equal((await providerFor(db, 'text')).id, 'codex')
})

void test('a task keeps the provider it started with, and an unknown one is refused', async () => {
  assert.equal((await providerFor(db, 'text', 'claude')).id, 'claude')
  await assert.rejects(providerFor(db, 'text', 'absent'), { code: 'unavailable' })
})

void test('one attempt does not wait for a provider that collects its tasks', async () => {
  const taskId = 'needs-a-workflow'
  await assert.rejects(runTaskWith(db, { ...request(), taskId }, 'claude'), {
    code: 'unavailable',
  })
  assert.deepEqual(await taskQueue(db).waiting(), [])
})

void test('a valid answer is returned from one attempt with a new task ID', async (t) => {
  const provider = use(t, [{ answer: '{"count":1}' }])
  assert.deepEqual(await runTask(request()), { count: 1 })
  assert.equal(provider.calls.length, 1)
  assert.match(provider.calls[0].taskId, /^[0-9a-f-]{36}$/)
})

void test('invalid output is repaired once, without repeating the earlier answer', async (t) => {
  const provider = use(t, [rejected, { answer: '{"count":2}' }])
  const logged: unknown[] = []
  for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const)
    t.mock.method(console, level, (...args: unknown[]) => void logged.push(args))
  assert.deepEqual(await runTask({ ...request(), taskId: 'repair-task' }), { count: 2 })
  const [first, second] = provider.calls
  assert.equal(second.taskId, 'repair-task')
  assert.ok(second.prompt.startsWith(first.prompt))
  assert.match(second.prompt, /count: invalid_type, expected number/)
  assert.doesNotMatch(second.prompt, /private/)
  assert.doesNotMatch(JSON.stringify(logged), /private/)
  assert.ok(second.deadlineMs > 0 && second.deadlineMs <= first.deadlineMs)
})

void test('a second invalid answer stops with ProviderError', async (t) => {
  const provider = use(t, [rejected, rejected, { answer: '{"count":3}' }])
  await assert.rejects(runTask(request()), (error) => {
    assert.ok(error instanceof ProviderError)
    assert.equal(error.code, 'invalid_output')
    assert.equal(error.error.code, 'invalid_output')
    assert.doesNotMatch(error.message, /private|synthetic prompt/)
    return true
  })
  assert.equal(provider.calls.length, 2)
})

void test('no other failure is attempted again', async (t) => {
  for (const code of ['timeout', 'interrupted', 'quota', 'signed_out', 'cancelled'] as const) {
    const error = { code, message: 'Synthetic.', effects: 'none' as const, resumeAt: 5 }
    const provider = use(t, [{ error }, { answer: '{"count":1}' }])
    await assert.rejects(runTask(request()), { name: 'ProviderError', code, error })
    assert.equal(provider.calls.length, 1, code)
  }
})
