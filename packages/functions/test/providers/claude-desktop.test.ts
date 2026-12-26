import assert from 'node:assert/strict'
import { mkdirSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, test, type TestContext } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { z } from 'zod'
import { claudeDesktopProvider } from '../../src/providers/adapters/claude-desktop.js'
import type { TaskRequest } from '../../src/providers/contract.js'
import { accessFile } from '../../src/providers/task-access.js'
import { assistantServer, claimNext, mcpClient } from './assistant-server.test.js'
import { complete, contractCases } from './contract-cases.js'
import type { FakeReply } from './fake-provider.js'

const open: (() => Promise<void> | void)[] = []
const closeAll = async () => {
  for (const close of open.splice(0).reverse()) await close()
}
after(closeAll)

/** A stand-in for the desktop app's worker, on the real MCP server and routes. */
async function standIn(client: ReturnType<typeof mcpClient>, reply: FakeReply) {
  const { taskId, claimToken } = await claimNext(client)
  if ('hang' in reply) {
    // A worker that never answers loses its claim. Two more get the task, then it has failed.
    for (let more = 0; more < 2; more++) await claimNext(client)
    return
  }
  if ('error' in reply) {
    await client.tool('release_task', { taskId, claimToken, reason: reply.error.code })
    return
  }
  const given = { taskId, claimToken, answer: reply.answer }
  const first = await client.tool('submit_result', given)
  if (JSON.parse(first.text).result === 'repair') await client.tool('submit_result', given)
}

contractCases('claude', async (reply) => {
  await closeAll()
  const server = await assistantServer()
  const client = mcpClient(server.root)
  open.push(() => server.close(), client.close)
  await client.ready
  standIn(client, reply).catch(() => {})
  return claudeDesktopProvider({ kysely: server.db })
})

const request = (changes: Partial<TaskRequest<{ ok: boolean }>> = {}) => ({
  taskId: 'synthetic-task',
  capability: 'text' as const,
  prompt: 'synthetic private prompt',
  schema: z.object({ ok: z.boolean() }),
  effort: 'medium' as const,
  tools: [],
  deadlineMs: 10_000,
  signal: new AbortController().signal,
  ...changes,
})

async function setup(t: TestContext) {
  await closeAll()
  const server = await assistantServer()
  const client = mcpClient(server.root)
  t.after(async () => {
    client.close()
    await server.close()
  })
  await client.ready
  return { ...server, client, provider: claudeDesktopProvider({ kysely: server.db }) }
}

void test('an unclaimed task outlives its deadline, which counts from the claim', async (t) => {
  const { provider, client } = await setup(t)
  const run = complete(provider, request({ deadlineMs: 400 }))
  await sleep(600)
  assert.deepEqual(await provider.check('synthetic-task'), { state: 'waiting' })
  const { taskId, claimToken } = await claimNext(client)
  await client.tool('submit_result', { taskId, claimToken, answer: '{"ok":true}' })
  const result = await run
  assert.ok(result.ok)
})

void test('cancelling while waiting stops the task and removes its text', async (t) => {
  const { provider, client, db } = await setup(t)
  const control = new AbortController()
  const run = complete(provider, request({ signal: control.signal }))
  while (!(await client.tool('list_tasks')).text.includes('synthetic-task')) await sleep(10)
  control.abort()
  const result = await run
  assert.equal(!result.ok && result.error.code, 'cancelled')
  const row = await db.selectFrom('jobApplierAssistantTasks').selectAll().executeTakeFirstOrThrow()
  assert.deepEqual([row.state, row.prompt, row.answer], ['cancelled', null, null])
  assert.ok((await client.tool('claim_task', { taskId: 'synthetic-task' })).isError)
})

void test('start returns at once, and collecting an unfinished task ends it', async (t) => {
  const { provider, client, queue } = await setup(t)
  await provider.start(request())
  assert.deepEqual(await provider.check('synthetic-task'), { state: 'waiting' })
  const { taskId, claimToken } = await claimNext(client)
  assert.deepEqual(await provider.check('synthetic-task'), { state: 'running' })
  for (let times = 0; times < 2; times++) {
    const result = await provider.collect('synthetic-task', request().schema)
    assert.equal(!result.ok && result.error.code, 'timeout')
  }
  const late = await client.tool('submit_result', { taskId, claimToken, answer: '{"ok":true}' })
  assert.equal(JSON.parse(late.text).result, 'refused')
  assert.deepEqual(await queue.waiting(), [])
})

void test('a restarted step picks up the answer it had asked for', async (t) => {
  const { provider, client, queue, db } = await setup(t)
  await queue.offer({
    provider: 'claude',
    taskId: 'synthetic-task',
    kind: 'text',
    prompt: 'asked before the restart',
    schema: z.toJSONSchema(request().schema),
    deadlineMs: 10_000,
  })
  const { taskId, claimToken } = await claimNext(client)
  await client.tool('submit_result', { taskId, claimToken, answer: '{"ok":true}' })
  const result = await complete(provider, request())
  assert.ok(result.ok)
  const row = await db.selectFrom('jobApplierAssistantTasks').selectAll().executeTakeFirstOrThrow()
  assert.deepEqual([row.claims, row.prompt], [1, null])
})

void test('a worker gets exactly the prompt and schema the caller gave', async (t) => {
  const { provider, client, queue } = await setup(t)
  const schema = z.object({
    ok: z.boolean().describe('Synthetic “description”.'),
    items: z.array(z.object({ name: z.string().min(2).max(9), note: z.string().nullish() })),
  })
  const line = 'Synthetic body: "quoted" \\ slash,\ttab, ünïcode 😀 </end> ${none}\r\n'
  const long = '  leading space\n' + line.repeat(Math.ceil(200_000 / line.length)) + '\n\n'
  assert.ok(long.length > 200_000)
  for (const prompt of ['short ' + line, long]) {
    const taskId = 'exact-' + prompt.length
    const answer = JSON.stringify({ ok: true, items: [] })
    const run = complete(provider, { ...request(), taskId, prompt, schema })
    const claim = await claimNext(client)
    assert.deepEqual(claim.answerSchema, z.toJSONSchema(schema, { io: 'input' }))
    const { claimToken, parts } = claim
    let received = claim.prompt
    for (let part = 2; part <= parts; part++) {
      const early = await client.tool('submit_result', { taskId, claimToken, answer })
      assert.equal(JSON.parse(early.text).result, 'incomplete')
      assert.ok((await client.tool('claim_task', { taskId, claimToken, part: part + 1 })).isError)
      const next = await client.tool('claim_task', { taskId, claimToken, part })
      assert.ok(next.text.length < 50_000)
      received += JSON.parse(next.text).prompt
    }
    assert.ok(received === prompt, 'the prompt changed on the way')
    assert.equal(parts > 1, prompt === long)
    await client.tool('submit_result', { taskId, claimToken, answer })
    assert.ok((await run).ok)
  }
  assert.deepEqual(await queue.waiting(), [])
})

void test('a rule JSON Schema cannot carry is still checked, and is invalid output', async (t) => {
  const { provider, client } = await setup(t)
  const schema = z.object({ ok: z.boolean().refine((ok) => !ok) })
  const run = complete(provider, request({ schema }))
  const { taskId, claimToken } = await claimNext(client)
  await client.tool('submit_result', { taskId, claimToken, answer: '{"ok":true}' })
  const result = await run
  assert.equal(!result.ok && result.error.code, 'invalid_output')
})

void test('task text reaches only the claim: not the list, logs, arguments or errors', async (t) => {
  const { provider, client, logged, access } = await setup(t)
  const run = complete(provider, request())
  let list = ''
  while (!list.includes('synthetic-task')) list = (await client.tool('list_tasks')).text
  assert.deepEqual(JSON.parse(list), { tasks: [{ taskId: 'synthetic-task', kind: 'text' }] })
  const { taskId, claimToken, prompt, answerSchema } = await claimNext(client)
  assert.equal(prompt, 'synthetic private prompt')
  assert.deepEqual(Object.keys((answerSchema as { properties: object }).properties), ['ok'])
  const rejected = await client.tool('submit_result', {
    taskId,
    claimToken,
    answer: '{"ok":"private answer"}',
  })
  assert.equal(JSON.parse(rejected.text).result, 'repair')
  await client.tool('submit_result', { taskId, claimToken, answer: '{"ok":true}' })
  await run
  const everything = [logged.join('\n'), client.stderr(), client.commandLine, rejected.text].join()
  assert.doesNotMatch(everything, /private/)
  assert.ok(!everything.includes(access.token) && !everything.includes(claimToken))
})

void test('the routes refuse a caller without the token and any preview copy', async (t) => {
  const { access, db } = await setup(t)
  assert.equal(statSync(accessFile()).mode & 0o777, 0o600)
  const call = (token: string) =>
    fetch(access.url + '/assistant/tasks/list', {
      method: 'POST',
      headers: {
        Origin: new URL(access.url).origin,
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + token,
      },
      body: '{}',
    }).then((response) => response.status)
  assert.equal(await call(access.token), 200)
  assert.equal(await call('wrong'), 401)
  process.env.JOB_APPLIER_PREVIEW = '1'
  t.after(() => delete process.env.JOB_APPLIER_PREVIEW)
  assert.equal(await call(access.token), 401)
  const result = await complete(claudeDesktopProvider({ kysely: db }), request())
  assert.equal(!result.ok && result.error.code, 'unavailable')
})

void test('other capabilities are unavailable and store no text', async (t) => {
  const { provider, db } = await setup(t)
  const result = await complete(provider, request({ capability: 'browser.act' }))
  assert.equal(!result.ok && result.error.code, 'unavailable')
  const row = await db.selectFrom('jobApplierAssistantTasks').selectAll().executeTakeFirstOrThrow()
  assert.deepEqual([row.state, row.prompt, row.answerSchema], ['failed', null, null])
})

// It reads the app's version with macOS's own plutil.
void test(
  'status says what it can see, and sign-in only after an answer',
  { skip: process.platform !== 'darwin' },
  async (t) => {
    const { root, db, client, queue } = await setup(t)
    const signal = new AbortController().signal
    const missing = await claudeDesktopProvider({
      kysely: db,
      app: join(root, 'absent.app'),
    }).status(signal)
    assert.equal(missing.installed, false)
    assert.deepEqual(missing.capabilities, [])
    assert.match(missing.collector?.problem ?? '', /not installed/)

    const app = join(root, 'Synthetic.app')
    mkdirSync(join(app, 'Contents'), { recursive: true })
    writeFileSync(
      join(app, 'Contents/Info.plist'),
      '<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>CFBundleShortVersionString</key><string>1.2.3</string></dict></plist>',
    )
    const provider = claudeDesktopProvider({ kysely: db, app })
    const before = await provider.status(signal)
    assert.deepEqual([before.installed, before.version, before.signedIn], [true, '1.2.3', false])
    assert.equal(before.collector?.signIn, 'not confirmed')
    assert.match(before.collector?.problem ?? '', /plugin/)

    client.notify('notifications/initialized')
    while (!(await queue.lastSeen()).plugin) await sleep(10)
    assert.match((await provider.status(signal)).collector?.problem ?? '', /Choose/)

    mkdirSync(join(root, 'local/lead'), { recursive: true })
    writeFileSync(join(root, 'local/lead/binding.json'), JSON.stringify({ thread: 'synthetic' }))
    assert.match((await provider.status(signal)).collector?.problem ?? '', /not listening/)
    await queue.seen('thread')
    const run = complete(provider, request())
    const { taskId, claimToken } = await claimNext(client)
    await client.tool('submit_result', { taskId, claimToken, answer: '{"ok":true}' })
    await run
    const ready = await provider.status(signal)
    assert.deepEqual([ready.signedIn, ready.collector?.signIn], [true, 'confirmed'])
    assert.equal(ready.collector?.problem, null)
    assert.ok(ready.collector?.threadSeenAt)
  },
)
