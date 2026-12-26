import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { promptParts, taskQueue } from '../../src/providers/task-queue.js'
import { database } from './assistant-server.test.js'

const task = {
  taskId: 'synthetic-task',
  kind: 'text',
  prompt: 'synthetic private prompt',
  schema: { type: 'object', properties: { ok: { type: 'boolean' } }, required: ['ok'] },
  deadlineMs: 60_000,
}
const id = task.taskId

async function setup(t: TestContext) {
  const db = await database()
  t.after(() => db.destroy())
  const clock = { now: 1_000_000 }
  const queue = taskQueue(db, () => clock.now)
  const row = () => db.selectFrom('jobApplierAssistantTasks').selectAll().executeTakeFirstOrThrow()
  const assertCleared = async () => {
    const { prompt, answerSchema, answer, claimHash } = await row()
    assert.deepEqual([prompt, answerSchema, answer, claimHash], [null, null, null, null])
  }
  return { db, clock, queue, row, assertCleared }
}

async function claimed(queue: ReturnType<typeof taskQueue>) {
  const claim = await queue.claim(id, 'worker')
  assert.ok(claim)
  return claim
}

void test('of two workers racing for one task, one gets it', async (t) => {
  const { queue } = await setup(t)
  await queue.offer(task)
  const claims = await Promise.all([queue.claim(id, 'one'), queue.claim(id, 'two')])
  const [won, ...others] = claims.filter(Boolean)
  assert.equal(others.length, 0)
  assert.equal(won?.prompt, task.prompt)
  assert.deepEqual(won?.schema, task.schema)
  assert.deepEqual(await queue.waiting(), [])
})

void test('a split prompt joins back exactly and no part is too long to travel', () => {
  for (const prompt of ['', 'short', '"\n\u0001'.repeat(30_000), 'a' + '😀'.repeat(60_000)]) {
    const parts = promptParts(prompt)
    assert.equal(parts.join(''), prompt)
    for (const part of parts) {
      assert.ok(JSON.stringify(part).length <= 40_000)
      assert.equal(Buffer.from(part).toString(), part, 'a character was split')
    }
  }
})

void test('the waiting list has IDs and kinds only', async (t) => {
  const { queue } = await setup(t)
  await queue.offer(task)
  assert.deepEqual(await queue.waiting(), [{ taskId: id, kind: 'text' }])
})

void test('an expired claim goes back, its token stops working, and three claims is the limit', async (t) => {
  const { queue, clock, row, assertCleared } = await setup(t)
  await queue.offer(task)
  const first = await claimed(queue)
  clock.now += task.deadlineMs
  assert.deepEqual(await queue.waiting(), [], 'the caller gets to report the timeout first')
  clock.now += 60_001
  assert.equal((await queue.waiting()).length, 1)
  assert.equal((await queue.submit(id, first.claimToken, '{"ok":true}')).result, 'refused')
  const second = await claimed(queue)
  assert.notEqual(second.claimToken, first.claimToken)
  assert.equal((await queue.submit(id, first.claimToken, '{"ok":true}')).result, 'refused')
  clock.now += task.deadlineMs + 60_001
  await claimed(queue)
  clock.now += task.deadlineMs + 60_001
  assert.equal(await queue.claim(id, 'fourth'), null)
  const { state, errorCode } = await row()
  assert.deepEqual([state, errorCode], ['failed', 'interrupted'])
  await assertCleared()
})

void test('an answer survives a restart between claim and submit, and is not asked for twice', async (t) => {
  const folder = mkdtempSync(join(tmpdir(), 'job-applier-queue-'))
  t.after(() => rmSync(folder, { recursive: true, force: true }))
  const file = join(folder, 'tasks.db')
  const before = await database(file)
  await taskQueue(before).offer(task)
  const claim = await claimed(taskQueue(before))
  await before.destroy()
  const { createBunSqliteKysely } = await import('@pikku/kysely-bun-sqlite')
  const after: typeof before = createBunSqliteKysely({ filename: file })
  t.after(() => after.destroy())
  const queue = taskQueue(after)
  assert.equal((await queue.submit(id, claim.claimToken, '{"ok":true}')).result, 'accepted')
  await queue.offer({ ...task, prompt: 'must not replace the first prompt' })
  assert.deepEqual(await queue.waiting(), [])
  assert.equal(await queue.take(id), '{"ok":true}')
})

void test('the text is gone once the answer is taken, and a later offer asks again', async (t) => {
  const { queue, row, assertCleared } = await setup(t)
  await queue.offer(task)
  const { claimToken } = await claimed(queue)
  assert.equal((await queue.submit(id, claimToken, '{"ok":true}')).result, 'accepted')
  assert.equal((await row()).prompt, null)
  assert.equal((await queue.submit(id, claimToken, '{"ok":false}')).result, 'refused')
  assert.equal(await queue.take(id), '{"ok":true}')
  assert.equal(await queue.take(id), null)
  await assertCleared()
  await queue.offer(task)
  assert.equal((await claimed(queue)).prompt, task.prompt)
})

void test('one repair is allowed and the rejection never quotes the answer', async (t) => {
  const { queue, row, assertCleared } = await setup(t)
  await queue.offer(task)
  const { claimToken } = await claimed(queue)
  const first = await queue.submit(id, claimToken, '{"ok":"private"}')
  assert.equal(first.result, 'repair')
  assert.match(first.message, /ok: invalid_type, expected boolean/)
  assert.doesNotMatch(first.message, /private/)
  const second = await queue.submit(id, claimToken, 'private words')
  assert.equal(second.result, 'failed')
  const { state, errorCode, errorMessage } = await row()
  assert.deepEqual([state, errorCode], ['failed', 'invalid_output'])
  assert.doesNotMatch(errorMessage ?? '', /private/)
  await assertCleared()
})

void test('a cancelled task cannot be claimed or answered, waiting or claimed', async (t) => {
  const { queue, row, assertCleared } = await setup(t)
  await queue.offer(task)
  await queue.cancel(id)
  assert.equal((await row()).state, 'cancelled')
  assert.equal(await queue.claim(id, 'worker'), null)
  await assertCleared()
  await queue.offer(task)
  const { claimToken } = await claimed(queue)
  await queue.cancel(id)
  assert.equal((await queue.submit(id, claimToken, '{"ok":true}')).result, 'refused')
  await assertCleared()
})

void test('a release puts an interrupted task back and fails any other', async (t) => {
  const { queue, row, assertCleared } = await setup(t)
  await queue.offer(task)
  const first = await claimed(queue)
  assert.equal(await queue.release(id, 'wrong-token', 'interrupted'), false)
  assert.equal(await queue.release(id, first.claimToken, 'interrupted'), true)
  assert.equal((await queue.waiting()).length, 1)
  const second = await claimed(queue)
  assert.equal(await queue.release(id, second.claimToken, 'needs_user'), true)
  assert.equal((await row()).errorCode, 'needs_user')
  await assertCleared()
})

void test('waiting work is announced once, then again after half an hour or on a fresh start', async (t) => {
  const { queue, clock } = await setup(t)
  assert.equal(await queue.announce(false), 0)
  await queue.offer(task)
  await queue.offer({ ...task, taskId: 'second' })
  assert.equal(await queue.announce(false), 2)
  assert.equal(await queue.announce(false), 0)
  assert.equal(await queue.announce(true), 2)
  await queue.offer({ ...task, taskId: 'third' })
  assert.equal(await queue.announce(false), 3)
  clock.now += 30 * 60_000 + 1
  assert.equal(await queue.announce(false), 3)
})
