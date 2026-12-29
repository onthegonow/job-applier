import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { z } from 'zod'
import { ActionError, codexTurn, type Turn } from '../../src/job-applier/codex-client.js'
import { failureOf } from '../../src/providers/adapters/app-server-errors.js'
import { codexProvider as codexProviderWith } from '../../src/providers/adapters/codex-text.js'
import { taskQueue } from '../../src/providers/task-queue.js'
import { unreachable, type TaskRequest } from '../../src/providers/contract.js'
import { awakeDeadline } from '../../src/lib/awake.js'
import { freshDatabase as database } from '../lib/fixtures/synthetic.js'
import { complete, contractCases } from './contract-cases.js'
import { standIn, turnInput } from '../lib/fixtures/stand-in-codex.js'
import { until } from '../lib/fixtures/until.js'
import type { FakeReply } from './fake-provider.js'

const db = await database()
after(() => db.destroy())
const codexProvider = (deps: { turn?: typeof codexTurn } = {}) =>
  codexProviderWith({ kysely: db, ...deps })

/** Behaves as `codexTurn` does for the reply: parsed data, or an `ActionError`. */
const scripted =
  (reply: FakeReply): typeof codexTurn =>
  async (input: Turn) => {
    if ('error' in reply) {
      const { code } = reply.error
      assert.ok(code === 'signed_out' || code === 'quota')
      throw new ActionError('connection', { code })
    }
    if ('answer' in reply) {
      try {
        return JSON.parse(reply.answer.trim().replace(/^```(?:json)?\s*|\s*```$/g, '')) as unknown
      } catch {
        throw new ActionError('response')
      }
    }
    return new Promise<never>((_, reject) => {
      const stop = (why: string) => {
        clearTimeout(timer)
        reject(new ActionError(why))
      }
      const timer = setTimeout(() => stop('timeout'), input.timeoutMs)
      input.signal.addEventListener('abort', () => stop('interrupted'), { once: true })
    })
  }

contractCases('codex', async (reply) => {
  const kysely = await database()
  after(() => kysely.destroy())
  return codexProviderWith({ kysely, turn: scripted(reply) })
})

const request = (changes: Partial<TaskRequest<unknown>> = {}): TaskRequest<unknown> => ({
  taskId: crypto.randomUUID(),
  capability: 'text',
  prompt: 'synthetic prompt',
  schema: z.object({ ok: z.boolean() }),
  effort: 'high',
  tools: [],
  deadlineMs: 10_000,
  signal: new AbortController().signal,
  ...changes,
})

async function failed(turn: typeof codexTurn, changes: Partial<TaskRequest<unknown>> = {}) {
  const result = await complete(codexProvider({ turn }), request(changes))
  assert.ok(!result.ok)
  return result.error
}

const throwing =
  (error: unknown): typeof codexTurn =>
  async () => {
    throw error
  }

void test('a text task runs isolated, with its own instructions and the request limits', async () => {
  let seen: Turn | undefined
  const task = request({ tools: ['ignored'] })
  await codexProvider({
    turn: async (input) => {
      seen = input
      return { ok: true }
    },
  }).start(task)
  assert.ok(seen)
  assert.equal(seen.mailOnly, true)
  assert.match(seen.instructions ?? '', /No tools/)
  assert.doesNotMatch(seen.instructions ?? '', /mail/i)
  assert.equal(seen.prompt, 'synthetic prompt')
  assert.equal(seen.effort, 'high')
  assert.equal(seen.timeoutMs, 10_000)
  assert.equal(seen.requestId, task.taskId)
  assert.equal(seen.threadId, undefined)
  assert.equal(seen.checkpoint, undefined)
  assert.equal(seen.approveFill, undefined)
  assert.equal(seen.verifyBrowserTask, undefined)
})

void test('the answer waits in the database, never in a claimable task', async () => {
  const task = request()
  let turns = 0
  const provider = codexProvider({
    turn: async () => {
      turns += 1
      return { ok: true }
    },
  })
  await provider.start(task)
  assert.deepEqual(await codexProvider().check(task.taskId), { state: 'ready' })
  assert.deepEqual(await taskQueue(db).waiting(), [])
  assert.equal(await taskQueue(db).claim(task.taskId, 'worker'), null)
  await provider.start(task)
  assert.equal(turns, 1, 'a step that runs again after a crash asks once')
  assert.ok((await codexProvider().collect(task.taskId, task.schema)).ok)
})

void test('other capabilities are unavailable and start no turn', async () => {
  const error = await failed(async () => assert.fail('no turn'), {
    capability: 'connector.calendar.write',
  })
  assert.deepEqual([error.code, error.effects], ['unavailable', 'none'])
})

void test('a task cancelled before it starts starts no turn', async () => {
  const error = await failed(async () => assert.fail('no turn'), { signal: AbortSignal.abort() })
  assert.equal(error.code, 'cancelled')
})

void test('each reason has one code and nothing from the failure is repeated', async () => {
  const codes = {
    timeout: 'timeout',
    interrupted: 'interrupted',
    connection: 'interrupted',
    response: 'invalid_output',
    permission: 'needs_user',
    browser: 'needs_user',
    workspace: 'needs_user',
    tab: 'needs_user',
    review: 'needs_user',
    fileAccess: 'needs_user',
    'private-reason': 'interrupted',
  }
  for (const [reason, code] of Object.entries(codes)) {
    const error = await failed(throwing(new ActionError(reason)))
    assert.deepEqual([error.code, error.effects], [code, 'none'], reason)
    assert.doesNotMatch(error.message, /private/)
  }
  const unknown = await failed(throwing(new Error('private vendor text')))
  assert.equal(unknown.code, 'interrupted')
  assert.doesNotMatch(unknown.message, /private/)
})

void test('a reset time is passed on only when one is supplied', async () => {
  const known = await failed(
    throwing(new ActionError('connection', { code: 'quota', resumeAt: 5000 })),
  )
  assert.deepEqual([known.code, known.resumeAt], ['quota', 5000])
  const unknown = await failed(throwing(new ActionError('connection', { code: 'quota' })))
  assert.ok(!('resumeAt' in unknown))
})

const failedTurn = (root: string) =>
  codexTurn(turnInput(root)).then(
    () => assert.fail('expected a failure'),
    (error: unknown) => {
      assert.ok(error instanceof ActionError)
      return { message: error.message, code: error.code, resumeAt: error.resumeAt }
    },
  )

void test('the reason a turn failed is read from its code alone', () => {
  const read = (codexErrorInfo: unknown) => failureOf({ codexErrorInfo, message: 'private' })
  for (const info of [
    'usageLimitExceeded',
    'projectSpendLimitExceeded',
    'organizationSpendLimitExceeded',
  ])
    assert.deepEqual(read(info), { code: 'quota' }, info)
  for (const info of ['unauthorized', { responseStreamDisconnected: { httpStatusCode: 401 } }])
    assert.equal(read(info).code, 'signed_out')
  assert.deepEqual(read('serverOverloaded'), {})
  // Without a status nothing answered, which is what a Mac without a network gets.
  assert.deepEqual(read({ httpConnectionFailed: { httpStatusCode: null } }), { unreachable: true })
  assert.deepEqual(read({ responseStreamDisconnected: { httpStatusCode: 503 } }), {})
})

void test('a quota failure resumes when the last used-up window resets', async (t) => {
  const { root } = standIn(t, {
    info: 'usageLimitExceeded',
    rateLimits: {
      primary: { usedPercent: 100, resetsAt: 1_900_000_000 },
      secondary: { usedPercent: 40, resetsAt: 1_999_999_999 },
    },
  })
  assert.deepEqual(await failedTurn(root), {
    message: 'connection',
    code: 'quota',
    resumeAt: 1_900_000_000_000,
  })
})

void test('the text adapter reports quota through the real turn', async (t) => {
  standIn(t, { info: 'usageLimitExceeded' })
  const result = await complete(codexProvider(), request())
  assert.ok(!result.ok)
  assert.equal(result.error.code, 'quota')
  assert.doesNotMatch(JSON.stringify(result), /private/)
})

void test('the real turn tells a deadline from a cancellation', { timeout: 10_000 }, async (t) => {
  const { requests } = standIn(t, { hang: true })
  const late = await complete(codexProvider(), request({ deadlineMs: 300 }))
  assert.equal(!late.ok && late.error.code, 'timeout')
  const control = new AbortController()
  const turns = () => requests().filter((r) => r.method === 'turn/start').length
  const before = turns()
  const ended = complete(codexProvider(), request({ signal: control.signal }))
  await until('the turn', () => turns() > before)
  control.abort()
  const stopped = await ended
  assert.equal(!stopped.ok && stopped.error.code, 'cancelled')
})

void test('a deadline leaves out the time asleep, and a turn lost to it says so', async () => {
  const time = { awake: 0, now: 0 }
  const clocks = { awake: () => time.awake, now: () => time.now }
  let ended = false
  const deadline = awakeDeadline(20, () => (ended = true), clocks)
  // The timer comes due after a sleep of an hour, in which the Mac was awake for 5 ms.
  Object.assign(time, { awake: 5, now: 60 * 60_000 })
  await new Promise((resolve) => setTimeout(resolve, 28))
  assert.deepEqual([ended, deadline.slept()], [false, true])
  time.awake = 20
  await new Promise((resolve) => setTimeout(resolve, 30))
  assert.equal(ended, true)

  const error = await failed(throwing(new ActionError('connection', { unreachable: true })))
  assert.deepEqual([error.code, error.message], ['interrupted', unreachable])
})

void test('an isolated turn may bring its own instructions', async (t) => {
  const { root, requests } = standIn(t, {})
  await codexTurn({ ...turnInput(root), instructions: 'Synthetic instructions.' })
  const { params } = requests().find((r) => r.method === 'thread/start')
  assert.equal(params.baseInstructions, 'Synthetic instructions.')
  assert.equal(params.developerInstructions, 'Synthetic instructions.')
})

void test('an isolation the server does not confirm starts no turn', async (t) => {
  const { requests } = standIn(t, { confirmsIsolation: false })
  const result = await complete(codexProvider(), request())
  assert.ok(!result.ok)
  assert.deepEqual([result.error.code, result.error.effects], ['unavailable', 'none'])
  assert.ok(!requests().some((r) => r.method === 'turn/start'))
})

// mail-isolation.test.ts has the other tool items, on the same turn.
void test('a tool item stops a text task, which may have had effects', async (t) => {
  standIn(t, { item: { method: 'item/started', type: 'mcpToolCall' } })
  const result = await complete(codexProvider(), request())
  assert.ok(!result.ok)
  assert.deepEqual([result.error.code, result.error.effects], ['interrupted', 'possible'])
})

void test('signed out is read from the account before any thread starts', async (t) => {
  const { requests } = standIn(t, { account: null, requiresOpenaiAuth: true })
  const result = await complete(codexProvider(), request())
  assert.equal(!result.ok && result.error.code, 'signed_out')
  assert.ok(!requests().some((r) => /^(thread|turn)\//.test(r.method)))
})

void test('a text answer may use a field named blocked', async (t) => {
  const { root } = standIn(t, { answer: '{"blocked":"review"}' })
  assert.deepEqual(await codexTurn(turnInput(root)), { blocked: 'review' })
  await assert.rejects(codexTurn({ ...turnInput(root), mailOnly: false }), { message: 'review' })
})

void test('status reports the version and a subscription sign-in without a turn', async (t) => {
  const { requests } = standIn(t, { account: { type: 'chatgpt' } })
  assert.deepEqual(await codexProvider().status(new AbortController().signal), {
    installed: true,
    launches: true,
    signedIn: true,
    version: '1.2.3',
    capabilities: ['text', 'browser.read', 'browser.act'],
  })
  assert.ok(!requests().some((r) => /^(thread|turn)\//.test(r.method)))
})

void test('status does not count an API key as signed in', async (t) => {
  standIn(t, { account: { type: 'apiKey' } })
  assert.equal((await codexProvider().status(new AbortController().signal)).signedIn, false)
})

void test('status reports a missing program', async (t) => {
  const { root } = standIn(t, {})
  process.env.JOB_APPLIER_CODEX_BIN = join(root, 'absent')
  assert.deepEqual(await codexProvider().status(new AbortController().signal), {
    installed: false,
    launches: false,
    signedIn: false,
    version: null,
    capabilities: [],
  })
})

void test('status returns at once when already cancelled', { timeout: 5000 }, async (t) => {
  const { root } = standIn(t, {})
  const status = await codexProvider().status(AbortSignal.abort())
  assert.equal(status.launches, false)
  assert.ok(!existsSync(join(root, 'requests')), 'no process was started')
})

void test('status returns when cancelled just after starting', { timeout: 5000 }, async (t) => {
  standIn(t, { silent: true })
  const control = new AbortController()
  const pending = codexProvider().status(control.signal)
  control.abort()
  assert.equal((await pending).launches, false)
})
