import assert from 'node:assert/strict'
import { cpSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, test, type TestContext } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { z } from 'zod'
import { claudeDesktopProvider } from '../../src/providers/adapters/claude-desktop.js'
import type { TaskRequest } from '../../src/providers/contract.js'
import { pluginVersion } from '../../src/providers/adapters/plugin-files.js'
import { readBinding } from '../../src/job-applier/lead-feed.js'
import { onOldPlugin } from '../../src/providers/main-thread.js'
import { accessFile } from '../../src/providers/task-access.js'
import {
  assistantServer,
  bindTo,
  claudeHasPlugin,
  claimNext,
  mcpClient,
  plugin,
  type McpClient,
} from '../lib/fixtures/assistant-server.js'
import { outreachSteps } from '../../src/job-applier/outreach-steps.js'
import { bindSteps, type StepHandler } from '../../src/providers/task-steps.js'
import { complete, contractCases } from './contract-cases.js'
import { answerAsWorker } from './setup-machine.test.js'
import type { FakeReply } from './fake-provider.js'

const open: (() => Promise<void> | void)[] = []
const closeAll = async () => {
  for (const close of open.splice(0).reverse()) await close()
}
after(closeAll)

/** A stand-in for the desktop app's worker, on the real MCP server and routes. */
async function standIn(client: McpClient, reply: FakeReply) {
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

type Machine = { server: Awaited<ReturnType<typeof assistantServer>>; client: McpClient }
let shared: Machine | undefined
/** The app and the plugin's own server without a task, as a worker has them. Tests share them. */
async function machine() {
  if (!shared) {
    await closeAll()
    const server = await assistantServer()
    shared = { server, client: mcpClient(server.root) }
    open.push(() => server.close(), shared.client.close)
    await shared.client.ready
    claudeHasPlugin()
  }
  await shared.server.db.deleteFrom('jobApplierAssistantTasks').execute()
  return shared
}
contractCases('claude', async (reply) => {
  // A worker that hangs asks for tasks until its server is closed, so it gets one of its own.
  const hangs = 'hang' in reply
  if (hangs) shared = undefined
  const { server, client } = await machine()
  if (hangs) shared = undefined
  standIn(client, reply).catch(() => {})
  return claudeDesktopProvider({ kysely: server.db, app: server.root })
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

async function appOnly(t: TestContext, { plugin = true } = {}) {
  await closeAll()
  shared = undefined
  const server = await assistantServer()
  t.after(server.close)
  claudeHasPlugin(plugin)
  const provider = claudeDesktopProvider({ kysely: server.db, app: server.root })
  return { ...server, provider }
}
async function setup() {
  const { server, client } = await machine()
  return {
    ...{ ...server, client },
    provider: claudeDesktopProvider({ kysely: server.db, app: server.root }),
  }
}

void test('an unclaimed task outlives its deadline, which counts from the claim', async (t) => {
  const { provider, client } = await setup()
  const run = complete(provider, request())
  while ((await provider.check('synthetic-task')).state !== 'waiting') await sleep(5)
  // Twice its deadline passes.
  const clock = Date.now
  t.mock.method(Date, 'now', () => clock() + 20_000)
  assert.deepEqual(await provider.check('synthetic-task'), { state: 'waiting' })
  const { taskId, claimToken } = await claimNext(client)
  await client.tool('submit_result', { taskId, claimToken, answer: '{"ok":true}' })
  const result = await run
  assert.ok(result.ok)
})

void test('cancelling while waiting stops the task and removes its text', async () => {
  const { provider, client, db } = await setup()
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

void test('start returns at once, and collecting an unfinished task ends it', async () => {
  const { provider, client, queue } = await setup()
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

void test('a restarted step picks up the answer it had asked for', async () => {
  const { provider, client, queue, db } = await setup()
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

void test('a worker gets exactly the prompt and schema the caller gave', async () => {
  const { provider, client, queue } = await setup()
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
    // The caller's own shape, which may carry remarks, or a stop that says why.
    const own = z.toJSONSchema(schema, { io: 'input' })
    const [offered] = (claim.answerSchema as { anyOf: (typeof own)[] }).anyOf
    const { remarks, ...properties } = offered.properties!
    assert.ok(remarks)
    assert.deepEqual({ $schema: own.$schema, ...offered, properties }, own)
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

void test('a rule JSON Schema cannot carry is still checked, and is invalid output', async () => {
  const { provider, client } = await setup()
  const schema = z.object({ ok: z.boolean().refine((ok) => !ok) })
  const run = complete(provider, request({ schema }))
  const { taskId, claimToken } = await claimNext(client)
  await client.tool('submit_result', { taskId, claimToken, answer: '{"ok":true}' })
  const result = await run
  assert.equal(!result.ok && result.error.code, 'invalid_output')
})

void test('task text reaches only the claim: not the list, logs, arguments or errors', async () => {
  const { provider, client, logged, access } = await setup()
  const run = complete(provider, request())
  let list = ''
  while (!list.includes('synthetic-task')) list = (await client.tool('list_tasks')).text
  assert.deepEqual(JSON.parse(list), { tasks: [{ taskId: 'synthetic-task', kind: 'text' }] })
  const { taskId, claimToken, prompt, answerSchema } = await claimNext(client)
  assert.equal(prompt, 'synthetic private prompt')
  const [own] = (answerSchema as { anyOf: { properties: object }[] }).anyOf
  assert.deepEqual(Object.keys(own.properties), ['ok', 'remarks'])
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
  const { access, db } = await appOnly(t)
  assert.equal(statSync(accessFile()).mode & 0o777, 0o600)
  const send = (token: string, version = pluginVersion) =>
    fetch(access.url + '/assistant/tasks/list', {
      method: 'POST',
      headers: {
        Origin: new URL(access.url).origin,
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + token,
        ...(version && { 'X-Job-Applier-Plugin': version }),
      },
      body: '{}',
    })
  const call = async (token: string) => (await send(token)).status
  assert.equal(await call(access.token), 200)
  assert.equal(await call('wrong'), 401)
  // A chat with another plugin version, or one too old to name its version, is told to update.
  for (const [version, words] of [
    ['0.4.0', /runs version 0\.4\.0 .*Job Applier needs .*Update the plugin.* new chat/],
    ['', /an older Job Applier plugin/],
  ] as const) {
    const old = await send(access.token, version)
    assert.equal(old.status, 426)
    assert.match(((await old.json()) as { message: string }).message, words)
  }
  process.env.JOB_APPLIER_PREVIEW = '1'
  t.after(() => delete process.env.JOB_APPLIER_PREVIEW)
  assert.equal(await call(access.token), 401)
  const result = await complete(claudeDesktopProvider({ kysely: db }), request())
  assert.equal(!result.ok && result.error.code, 'unavailable')
})

void test('a main thread on an old plugin is named as such until it is heard again', async (t) => {
  const { access, db, provider, queue } = await appOnly(t)
  const thread = '00000000-0000-4000-8000-000000000001'
  const refuse = async (path: string, body: unknown) => {
    const headers = {
      Origin: new URL(access.url).origin,
      'Content-Type': 'application/json',
      Authorization: 'Bearer ' + access.token,
      'X-Job-Applier-Plugin': '0.4.0',
    }
    const init = { method: 'POST', headers, body: JSON.stringify(body) }
    assert.equal((await fetch(`${access.url}/assistant/${path}`, init)).status, 426)
  }
  const old = async () => onOldPlugin(db, (await readBinding(db))!)
  const calls = [
    ['claude', 'tasks/wait', { session: thread }],
    ['codex', 'updates/poll', { thread }],
  ] as const
  for (const [assistant, path, body] of calls) {
    await bindTo(db, assistant, { thread })
    // Another chat on an old plugin says nothing about the main one.
    await refuse(path, { session: 'other', thread: 'other' })
    assert.equal(await old(), false)
    await refuse(path, body)
    assert.equal(await old(), true)
    if (assistant === 'claude') assert.equal(await provider.blocker!(), 'old_plugin')
    await sleep(2)
    if (assistant === 'claude') await queue.listening()
    else await bindTo(db, assistant, { thread, polledMs: Date.now() })
    assert.equal(await old(), false)
  }
})

void test('an old plugin is told how to update by every tool of both assistants', async (t) => {
  const { root, requests, access } = await appOnly(t)
  // An app without code to publish leaves the plugin with its own.
  writeFileSync(accessFile(), JSON.stringify({ url: access.url, token: access.token }))
  // Both plugins ship these scripts. ChatGPT's server is started with --main-thread.
  for (const args of [[], ['--main-thread']]) {
    const to = join(root, 'old' + args.length)
    cpSync(join(plugin, 'scripts'), to, { recursive: true })
    const file = join(to, 'job-applier.mjs')
    const text = readFileSync(file, 'utf8')
    assert.ok(text.includes(`version: '${pluginVersion}'`))
    writeFileSync(file, text.replace(`version: '${pluginVersion}'`, "version: '0.4.0'"))
    const server = [join(to, 'tasks-server.mjs'), ...args]
    const client = mcpClient(root, { command: process.execPath, args: server })
    t.after(() => client.close())
    const { result } = await client.request('tools/list')
    const { tools } = result as { tools: { name: string }[] }
    assert.equal(tools.length, args.length ? 7 : 10)
    for (const { name } of tools) {
      const before = requests.length
      const answer = await client.tool(name, {
        taskId: 'x',
        claimToken: 'x',
        name: 'x',
        input: {},
        answer: '{}',
        reason: 'interrupted',
        sequence: 1,
      })
      assert.ok(answer.isError, name)
      assert.match(answer.text, /runs version 0\.4\.0 .*Update the plugin.* new chat/, name)
      assert.equal(requests.length, before + 1, name + ' asks once')
    }
  }
})

void test('each start looks for the plugin, and names it when it is missing', async (t) => {
  const { provider, queue } = await appOnly(t, { plugin: false })
  await provider.start(request())
  const state = await provider.check('synthetic-task')
  assert.ok(state.state === 'failed' && state.error.code === 'unavailable')
  assert.match(state.error.message, /does not have the Job Applier plugin/)
  assert.deepEqual(await queue.waiting(), [])
  // The same task works as soon as the plugin is there.
  claudeHasPlugin()
  await provider.start(request())
  assert.deepEqual(await provider.check('synthetic-task'), { state: 'waiting' })
})

void test('other capabilities are unavailable and store no text', async (t) => {
  const { provider, db } = await appOnly(t)
  const result = await complete(provider, request({ capability: 'connector.calendar.write' }))
  assert.equal(!result.ok && result.error.code, 'unavailable')
  const row = await db.selectFrom('jobApplierAssistantTasks').selectAll().executeTakeFirstOrThrow()
  assert.deepEqual([row.state, row.prompt, row.answerSchema], ['failed', null, null])
})

// It reads the app's version with macOS's own plutil.
void test(
  'status says what it can see, and sign-in only after an answer',
  { skip: process.platform !== 'darwin' },
  async (t) => {
    const { root, db, queue } = await appOnly(t, { plugin: false })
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

    claudeHasPlugin()
    assert.match((await provider.status(signal)).collector?.problem ?? '', /Choose/)

    await bindTo(db, 'claude')
    assert.match((await provider.status(signal)).collector?.problem ?? '', /not heard/)
    await queue.listening()
    const run = complete(provider, request())
    await answerAsWorker(queue, { ok: true })
    await run
    const ready = await provider.status(signal)
    assert.deepEqual([ready.signedIn, ready.collector?.signIn], [true, 'confirmed'])
    assert.equal(ready.collector?.problem, null)
    assert.ok(ready.collector?.threadSeenAt)
  },
)

/** Stands in for the outreach handler, so the calls are seen and nothing else is needed. */
function stubSteps(t: TestContext, answer: StepHandler['answer']) {
  const original = { ...outreachSteps }
  t.after(() => Object.assign(outreachSteps, original))
  Object.assign(outreachSteps, {
    tools: [{ name: 'synthetic_check', description: 'Synthetic leave.', inputSchema: {} }],
    answer,
  })
}

const post = (access: { url: string; token: string }, path: string, body: unknown) =>
  fetch(access.url + '/assistant/tasks/' + path, {
    method: 'POST',
    headers: {
      Origin: new URL(access.url).origin,
      'Content-Type': 'application/json',
      Authorization: 'Bearer ' + access.token,
      'X-Job-Applier-Plugin': pluginVersion,
    },
    body: JSON.stringify(body),
  })

void test('a browser worker asks for leave from saved context, across a restart', async (t) => {
  const { db, provider, access, stop, start, logged } = await appOnly(t)
  const calls: unknown[] = []
  stubSteps(t, async (_services, context, call) => {
    calls.push({ context, call })
    if (call.name === 'tab') throw new Error('tab')
    if (call.name === 'broken') throw new Error('private words')
    return { sendAllowed: true }
  })
  const services = { kysely: db } as unknown as Parameters<typeof bindSteps>[0]
  const steps = bindSteps(services, 'outreach', { revision: 'one' })
  await provider.start(request({ capability: 'browser.act', steps }))
  const taskId = 'synthetic-task'
  const claimBy = async (worker?: string) => {
    const response = await post(access, 'claim', { taskId, sessionId: 'synthetic', worker })
    return ((await response.json()) as { claim: { claimToken: string; prompt: string } | null })
      .claim
  }
  assert.equal(await claimBy(), null, 'a text worker cannot take browser work')
  assert.equal(await claimBy('job-applier:mail-reader'), null)
  const claim = await claimBy('job-applier:browser-worker')
  assert.ok(claim)
  assert.ok(claim.prompt.endsWith('synthetic private prompt'))
  assert.match(claim.prompt, /synthetic_check: Synthetic leave\./)
  const step = (name: string, claimToken = claim.claimToken) =>
    post(access, 'step', { taskId, claimToken, name, input: { sample: 1 } })
  assert.deepEqual(await (await step('synthetic_check')).json(), {
    live: true,
    answer: { sendAllowed: true },
  })
  await stop()
  await start()
  assert.equal((await step('synthetic_check')).status, 200)
  const seen = {
    context: { revision: 'one' },
    call: { name: 'synthetic_check', input: { sample: 1 } },
  }
  assert.deepEqual(calls, [seen, seen])
  assert.deepEqual(await (await step('tab')).json(), {
    live: true,
    answer: { stop: true, blocked: 'tab' },
  })
  const broken = await step('broken')
  assert.equal(broken.status, 409)
  assert.doesNotMatch((await broken.text()) + logged.join(), /private words/)
  await provider.clear(taskId)
  assert.deepEqual(await (await step('synthetic_check')).json(), { live: false, answer: null })
  assert.equal(calls.length, 4, 'a cancelled task asks nothing')
  const state = await provider.check(taskId)
  assert.equal(state.state === 'failed' && state.error.effects, 'possible')
  // The step that started it runs again: neither it nor a refusal hides that a worker had it.
  await provider.start(request({ capability: 'browser.act', steps }))
  await provider.start(request({ capability: 'browser.act', steps, signal: AbortSignal.abort() }))
  assert.deepEqual(await provider.check(taskId), state)
})
