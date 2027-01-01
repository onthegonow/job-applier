import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { createBunSqliteKysely } from '@pikku/kysely-bun-sqlite'
import { feed } from '../../src/job-applier/inbox.js'
import { keepRemarks, readRemarks } from '../../src/providers/remarks.js'
import { promptParts, taskQueue } from '../../src/providers/task-queue.js'
import { freshDatabase as database } from '../lib/fixtures/synthetic.js'

const task = {
  provider: 'synthetic',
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

void test('the list has IDs and kinds only, and of two workers racing for one task, one gets it', async (t) => {
  const { queue } = await setup(t)
  await queue.offer(task)
  assert.deepEqual(await queue.waiting(), [{ taskId: id, kind: 'text' }])
  const claims = await Promise.all([queue.claim(id, 'one'), queue.claim(id, 'two')])
  const [won, ...others] = claims.filter(Boolean)
  assert.equal(others.length, 0)
  assert.equal(won?.prompt, task.prompt)
  // What the task asked for, and a stop that says why. Either may carry remarks.
  const [own, stop] = won?.schema.anyOf as { properties: Record<string, unknown> }[]
  assert.deepEqual(Object.keys(own.properties), ['ok', 'remarks'])
  assert.ok('anyOf' in stop)
  assert.deepEqual(await queue.waiting(), [])
})

void test('what an assistant noticed is kept for its job, without private details, and is no news', async (t) => {
  const { db, queue } = await setup(t)
  const run = { workflowRunId: 'run', workflow: 'synthetic', status: 'running' }
  await db
    .insertInto('workflowRuns')
    .values({ ...run, input: JSON.stringify({ jobId: '42' }) })
    .execute()
  await queue.offer({ ...task, runId: 'run' })
  const { claimToken } = await claimed(queue)
  const text =
    'Ask\nsomebody@example.com or +49 30 1234567 at https://example.com/apply?key=private.'
  const answer = { ok: true, remarks: [{ kind: 'unexpected', text }] }
  assert.equal((await queue.submit(id, claimToken, JSON.stringify(answer))).result, 'accepted')
  const shown = async () =>
    (await readRemarks(db)).map(({ taskId, jobId, kind, text: said }) => [
      ...[taskId, jobId, kind, said],
    ])
  const first = [id, '42', 'unexpected', 'Ask […] or […] at example.com']
  assert.deepEqual(await shown(), [first])
  const { events } = await feed(db, { session: 'tray' }, { enabled: false }, false, 0)
  assert.deepEqual(events, [])
  // A text that repeats an answer to a form is dropped, and a plain yes gives nothing away.
  const from = { taskId: 'form:1', jobId: '7' }
  const said = (each: string) => [{ kind: 'other' as const, text: each }]
  const hidden = ['Yes', 'Lisbon', 'I led the made up harbour project for years']
  await keepRemarks(db, from, said('It wants Lisbon twice.'), hidden)
  await keepRemarks(db, from, said('It shows led the made up harbour.'), hidden)
  await keepRemarks(db, from, said('Yes is the only choice.'), hidden)
  await keepRemarks(db, from, said('Yes is the only choice.'), hidden)
  assert.deepEqual(await shown(), [['form:1', '7', 'other', 'Yes is the only choice.'], first])
})

void test('a worker that cannot do a text ends it, and its reason is kept', async (t) => {
  const { db, queue, row, assertCleared } = await setup(t)
  await queue.offer(task)
  const { claimToken } = await claimed(queue)
  const answer = '{"blocked":"other","why":"The posting is empty."}'
  assert.equal((await queue.submit(id, claimToken, answer)).result, 'accepted')
  assert.deepEqual([(await row()).state, (await row()).errorCode], ['failed', 'needs_user'])
  await assertCleared()
  const [{ kind, text }] = await readRemarks(db)
  assert.deepEqual([kind, text], ['stopped', 'The posting is empty.'])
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

void test('an expired claim goes back, its token stops working, and three claims is the limit', async (t) => {
  const { queue, clock, row, assertCleared } = await setup(t)
  await queue.offer(task)
  const first = await claimed(queue)
  clock.now += task.deadlineMs - 1
  assert.deepEqual(await queue.waiting(), [])
  clock.now += 1
  assert.equal((await queue.waiting()).length, 1)
  assert.equal((await queue.submit(id, first.claimToken, '{"ok":true}')).result, 'refused')
  const second = await claimed(queue)
  assert.notEqual(second.claimToken, first.claimToken)
  assert.equal((await queue.submit(id, first.claimToken, '{"ok":true}')).result, 'refused')
  clock.now += task.deadlineMs
  await claimed(queue)
  clock.now += task.deadlineMs
  assert.equal(await queue.claim(id, 'fourth'), null)
  const { state, errorCode } = await row()
  assert.deepEqual([state, errorCode], ['failed', 'timeout'])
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
  const after: typeof before = createBunSqliteKysely({ filename: file })
  t.after(() => after.destroy())
  const queue = taskQueue(after)
  assert.equal((await queue.submit(id, claim.claimToken, '{"ok":true}')).result, 'accepted')
  await queue.offer({ ...task, prompt: 'must not replace the first prompt' })
  assert.deepEqual(await queue.waiting(), [])
  assert.equal((await queue.read(id))?.answer, '{"ok":true}')
})

void test('the text is gone once the answer is cleared, and a later offer asks again', async (t) => {
  const { queue, row, assertCleared } = await setup(t)
  await queue.offer(task)
  const { claimToken } = await claimed(queue)
  assert.equal((await queue.submit(id, claimToken, '{"ok":true}')).result, 'accepted')
  assert.equal((await row()).prompt, null)
  assert.equal((await queue.submit(id, claimToken, '{"ok":false}')).result, 'refused')
  assert.equal((await queue.read(id))?.answer, '{"ok":true}')
  await queue.clear(id)
  assert.equal((await row()).state, 'answered')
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
  await queue.clear(id)
  assert.equal((await row()).state, 'cancelled')
  assert.equal(await queue.claim(id, 'worker'), null)
  await assertCleared()
  await queue.offer(task)
  const { claimToken } = await claimed(queue)
  await queue.clear(id)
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
  assert.equal(await queue.announce(false, 'synthetic'), 0)
  await queue.offer(task)
  await queue.offer({ ...task, taskId: 'second' })
  assert.equal(await queue.announce(false, 'synthetic'), 2)
  assert.equal(await queue.announce(false, 'synthetic'), 0)
  assert.equal(await queue.announce(true, 'synthetic'), 2)
  await queue.offer({ ...task, taskId: 'third' })
  assert.equal(await queue.announce(false, 'synthetic'), 3)
  clock.now += 30 * 60_000 + 1
  assert.equal(await queue.announce(false, 'synthetic'), 3)
})

const act = {
  ...task,
  kind: 'browser.act',
  once: true,
  steps: { handler: 'outreach', context: { revision: 'synthetic' } },
}
const lost = async (row: () => Promise<Record<string, unknown>>) => {
  const { state, errorCode, errorEffects, stepContext } = await row()
  assert.deepEqual(
    [state, errorCode, errorEffects, stepContext],
    ['failed', 'unknown_outcome', 'possible', null],
  )
}

void test('work that changes something outside is handed out once, however its claim ends', async (t) => {
  const ends: Record<string, (s: Awaited<ReturnType<typeof setup>>, token: string) => unknown> = {
    lapsed: ({ clock }) => (clock.now += task.deadlineMs),
    interrupted: ({ queue }, token) => queue.release(id, token, 'interrupted'),
    unavailable: ({ queue }, token) => queue.release(id, token, 'unavailable'),
    collected: ({ queue }) => queue.giveUp(id),
    invalid: async ({ queue }, token) => {
      await queue.submit(id, token, '{}')
      assert.equal((await queue.submit(id, token, '{}')).result, 'failed')
    },
  }
  for (const [name, end] of Object.entries(ends)) {
    const s = await setup(t)
    await s.queue.offer(act)
    const { claimToken } = await claimed(s.queue)
    await end(s, claimToken)
    assert.deepEqual(await s.queue.waiting(), [], name)
    await lost(s.row)
    // The step that started it runs again after a crash.
    await s.queue.offer(act)
    assert.equal(await s.queue.claim(id, 'again'), null, name)
    assert.equal(await s.queue.step(id, claimToken), null, name)
    await lost(s.row)
  }
})

void test('once cancelled or cleared after a claim it is not asked again, but unclaimed it may be', async (t) => {
  const { queue } = await setup(t)
  await queue.offer(act)
  await queue.clear(id)
  await queue.offer(act)
  const { claimToken } = await claimed(queue)
  assert.equal((await queue.submit(id, claimToken, '{"ok":true}')).result, 'accepted')
  await queue.clear(id)
  await queue.offer(act)
  assert.deepEqual(await queue.waiting(), [])
})

void test('work moves to another browser only before it began, and never past a check', async (t) => {
  const browser = { use: 'background' as const, again: '{"prompt":"synthetic"}', moves: 0 }
  const moving = { ...act, schema: {}, browser }
  const ended = async (work: (s: Awaited<ReturnType<typeof setup>>) => Promise<unknown>) => {
    const s = await setup(t)
    await s.queue.offer(moving)
    await work(s)
    const { state, errorCode, request } = await s.row()
    return { ...s, end: [state, errorCode, !!request] }
  }
  const says = (blocked: string) => async (s: Awaited<ReturnType<typeof setup>>) => {
    const { claimToken } = await claimed(s.queue)
    await s.queue.step(id, claimToken)
    await s.queue.submit(id, claimToken, JSON.stringify({ blocked }))
  }
  const waits = await ended(says('signIn'))
  assert.deepEqual(waits.end, ['failed', 'no_browser', true])
  await waits.assertCleared()
  // The same work under the same ID, once, in the other browser.
  const again = { ...moving, browser: { ...browser, use: 'person' as const, moves: 1 } }
  await waits.queue.offer(again)
  await waits.queue.offer(again)
  await claimed(waits.queue)
  assert.equal(await waits.queue.claim(id, 'other'), null)
  assert.deepEqual((await ended(says('review'))).end, ['answered', null, false])
  // The app itself moves a task whose browser is gone, so a worker's word for that moves nothing.
  assert.deepEqual((await ended(says('browser'))).end, ['answered', null, false])
  const begun = async (s: Awaited<ReturnType<typeof setup>>) => {
    const { claimToken } = await claimed(s.queue)
    await s.queue.startedWork(id)
    assert.equal(await s.queue.park(id, 'signIn'), false)
    await s.queue.submit(id, claimToken, '{"blocked":"signIn"}')
  }
  assert.deepEqual((await ended(begun)).end, ['answered', null, false])
})

void test('an answer that the browser is missing is corrected once when no call was made', async (t) => {
  const browser = { use: 'background' as const, again: '{"prompt":"synthetic"}', moves: 0 }
  for (const learns of [true, false]) {
    const { queue, row } = await setup(t)
    await queue.offer({ ...act, schema: {}, browser })
    const { claimToken } = await claimed(queue)
    const gaveUp = () => queue.submit(id, claimToken, '{"blocked":"browser"}')
    const { result, message } = await gaveUp()
    assert.equal(result, 'repair')
    assert.match(message, /browser_open/)
    if (learns) {
      await queue.step(id, claimToken)
      assert.equal((await queue.submit(id, claimToken, '{}')).result, 'accepted')
      continue
    }
    assert.equal((await gaveUp()).result, 'failed')
    const { state, errorCode, errorEffects, begun } = await row()
    assert.deepEqual([state, errorCode, errorEffects, begun], ['failed', 'invalid_output', null, 0])
  }
})

void test('a send given up after one look is looked at again once', async (t) => {
  const browser = { use: 'background' as const, again: '{"prompt":"synthetic"}', moves: 0 }
  for (const [kind, looks, result] of [
    ['outreach', 1, 'repair'],
    ['outreach', 2, 'accepted'],
    ['read', 1, 'accepted'],
  ] as const) {
    const { queue } = await setup(t)
    const steps = { handler: 'browser', context: { kind } }
    await queue.offer({ ...act, steps, schema: {}, browser })
    const { claimToken } = await claimed(queue)
    const stop = () => queue.submit(id, claimToken, '{"blocked":"review"}')
    for (let i = 0; i < looks; i++) await queue.step(id, claimToken)
    assert.equal((await stop()).result, result)
    if (result === 'repair') assert.equal((await stop()).result, 'accepted')
  }
})

void test('each step renews the claim, and nothing is answered once it is over', async (t) => {
  const { queue, clock } = await setup(t)
  await queue.offer(act)
  const { claimToken } = await claimed(queue)
  for (let times = 0; times < 4; times++) {
    clock.now += task.deadlineMs - 1
    assert.deepEqual(await queue.step(id, claimToken), {
      handler: 'outreach',
      context: { revision: 'synthetic' },
    })
  }
  assert.equal(await queue.step(id, 'wrong'), null)
  await queue.clear(id)
  assert.equal(await queue.step(id, claimToken), null)
})

void test('leave is refused until every part of the rules was read, and to a task without steps', async (t) => {
  const { queue } = await setup(t)
  await queue.offer({ ...act, prompt: 'rule '.repeat(20_000) })
  const { claimToken, parts } = await claimed(queue)
  assert.equal(await queue.step(id, claimToken), null)
  for (let part = 2; part <= parts; part++) await queue.readPart(id, claimToken, part)
  assert.ok(await queue.step(id, claimToken))
  await queue.offer({ ...task, taskId: 'plain' })
  const plain = await queue.claim('plain', 'worker')
  assert.equal(await queue.step('plain', plain!.claimToken), null)
})

void test('missing tools are remembered from the last task that needed them', async (t) => {
  const { queue, clock } = await setup(t)
  const missing = () => queue.missingTools('synthetic')
  const schema = {}
  await queue.offer({ ...task, kind: 'browser.read', schema })
  const first = await claimed(queue)
  await queue.submit(id, first.claimToken, '{"blocked":"browser"}')
  await queue.offer({ ...task, taskId: 'mail', kind: 'connector.gmail.read' })
  const mail = await queue.claim('mail', 'worker')
  await queue.release('mail', mail!.claimToken, 'unavailable')
  assert.deepEqual(await missing(), { browser: true, mail: true })
  clock.now += 1
  await queue.offer({ ...task, taskId: 'later', kind: 'browser.act', schema })
  const later = await queue.claim('later', 'worker')
  await queue.submit('later', later!.claimToken, '{"blocked":"tab"}')
  assert.deepEqual(await missing(), { browser: false, mail: true })
})

const read = { ...task, kind: 'browser.read' }
const ids = async (queue: ReturnType<typeof taskQueue>) =>
  (await queue.waiting()).map(({ taskId }) => taskId)

void test('one browser task is out at a time, the person’s first and then the oldest', async (t) => {
  const { queue, clock } = await setup(t)
  for (const each of [task, { ...read, taskId: 'read' }, { ...act, taskId: 'fill' }, read]) {
    await queue.offer({ ...each, taskId: each === task ? 'text' : each.taskId })
    clock.now += 1
  }
  // Only the browser task whose turn it is can be seen or taken. Other work is not held back.
  assert.deepEqual(await ids(queue), ['fill', 'text'])
  assert.equal(await queue.claim('read', 'early'), null)
  assert.ok(await queue.claim('text', 'worker'))
  const [fill, ...others] = (
    await Promise.all(['read', 'fill', id].map((taskId) => queue.claim(taskId, taskId)))
  ).filter(Boolean)
  assert.equal(others.length, 0)
  // The ones behind it are announced when the seat is free, not before.
  assert.equal(await queue.announce(false, 'synthetic'), 0)
  assert.equal((await queue.submit('fill', fill!.claimToken, '{"ok":true}')).result, 'accepted')
  assert.deepEqual(await ids(queue), ['read'])
  assert.equal(await queue.announce(false, 'synthetic'), 1)
  assert.equal(await queue.claim(id, 'early'), null)
  const first = await queue.claim('read', 'worker')
  assert.equal(await queue.release('read', first!.claimToken, 'needs_user'), true)
  assert.ok(await queue.claim(id, 'worker'))
})

void test('a run that has the browser keeps its seat until it ends, except while its task waits here', async (t) => {
  const { db, queue } = await setup(t)
  const run = { workflow: 'synthetic', status: 'running', input: '{}' }
  for (const workflowRunId of ['form', 'outreach', 'other'])
    await db
      .insertInto('workflowRuns')
      .values({ ...run, workflowRunId })
      .execute()
  const end = (workflowRunId: string) =>
    db
      .updateTable('workflowRuns')
      .set({ status: 'completed' })
      .where('workflowRunId', '=', workflowRunId)
      .execute()
  // Its assistant works inside the run, so no task shows that the browser is in use.
  assert.deepEqual([await queue.seat('form'), await queue.seat('form')], [true, true])
  assert.equal(await queue.seat('outreach'), false)
  await queue.offer({ ...read, runId: 'other' })
  assert.deepEqual(await ids(queue), [])
  assert.equal(await queue.claim(id, 'worker'), null)
  await end('form')
  assert.equal(await queue.seat('outreach'), true)
  assert.equal(await queue.claim(id, 'worker'), null)
  // Once its own task waits for a worker, the claim is what seats it.
  await queue.offer({ ...act, taskId: 'send', runId: 'outreach' })
  assert.deepEqual(await ids(queue), ['send'])
  const send = await queue.claim('send', 'worker')
  assert.equal((await queue.submit('send', send!.claimToken, '{"ok":true}')).result, 'accepted')
  assert.equal(await queue.claim(id, 'worker'), null)
  await end('outreach')
  assert.ok(await queue.claim(id, 'worker'))
})
