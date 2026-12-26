import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { test } from 'node:test'
import { KyselyLeaseService, KyselyWorkflowService } from '@pikku/kysely'
import { createBunSqliteKysely } from '@pikku/kysely-bun-sqlite'
import { sql } from 'kysely'
import { z } from 'zod'
import type { DB } from '#job-db/schema.gen.js'
import {
  ProviderError,
  providerFor,
  runTask,
  setProviderForTests,
} from '../../src/providers/registry.js'
import { fakeProvider, type FakeReply } from './fake-provider.js'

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

void test('the chosen provider is Codex until a test replaces it', async (t) => {
  assert.equal((await providerFor('text')).id, 'codex')
  use(t, [])
  assert.equal((await providerFor('text')).id, 'fake')
  setProviderForTests(null)
  assert.equal((await providerFor('text')).id, 'codex')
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

// The saved-workflow store the app uses, on the app's own migrations.
async function workflowStore(t: { after: (fn: () => Promise<void>) => void }) {
  const db = createBunSqliteKysely<DB>({ filename: ':memory:' })
  t.after(() => db.destroy())
  const folder = new URL('../../../../db/sqlite/', import.meta.url)
  for (const file of readdirSync(folder)
    .filter((name) => name.endsWith('.sql'))
    .sort()) {
    const migration = readFileSync(new URL(file, folder), 'utf8').replace(/--.*$/gm, '')
    for (const statement of migration.split(';').filter((part) => part.trim()))
      await sql.raw(statement).execute(db)
  }
  const kysely = db as unknown as ConstructorParameters<typeof KyselyLeaseService>[0]
  const store = new KyselyWorkflowService(kysely, { leaseService: new KyselyLeaseService(kysely) })
  await store.init()
  return store
}

void test('ProviderError keeps its code through a failed workflow step', async (t) => {
  use(t, [{ error: { code: 'quota', message: 'Synthetic limit.', effects: 'none' } }])
  const workflows = await workflowStore(t)
  const runId = await workflows.createRun('synthetic', {}, true, 'synthetic', { type: 'test' })
  const step = await workflows.insertStepState(runId, 'ask', 'synthetic', {}, { retries: 0 })
  await runTask(request()).then(
    () => assert.fail('expected a failure'),
    (error: Error) => workflows.setStepError(step.stepId, error),
  )
  const stored = await workflows.getStepState(runId, 'ask')
  assert.equal(stored.status, 'failed')
  assert.equal(stored.error?.name, 'ProviderError')
  assert.equal(stored.error?.code, 'quota')
  assert.equal(stored.error?.message, 'Synthetic limit.')
})
