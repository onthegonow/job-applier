import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { z } from 'zod'
import { codexProvider } from '../../src/providers/adapters/codex-text.js'
import { Blocked, type TaskRequest } from '../../src/providers/contract.js'
import type { BoundSteps } from '../../src/providers/task-steps.js'
import { taskQueue } from '../../src/providers/task-queue.js'
import { freshDatabase as database } from '../lib/fixtures/synthetic.js'

const original = process.env.JOB_APPLIER_CODEX_BIN
const threadId = '11111111-2222-4333-8444-555555555555'
type Ask = { method: string; params: Record<string, unknown> }

type Server = { command?: string; enabled?: boolean }
type Mac = { servers?: Record<string, Server>; merges?: boolean }
/**
 * Stands in for the program: it asks the app each question in turn, then answers the task. The
 * person's MCP `servers` are in its settings, and a thread's settings are merged into them as the
 * real one does, unless `merges` is false.
 */
function browserStandIn(
  t: TestContext,
  /** What it asks for, or the same for each word that a prompt can hold. */
  asks: Ask[] | Record<string, Ask[]>,
  answer = '{"ok":true}',
  { servers = {}, merges = true }: Mac = {},
) {
  const root = mkdtempSync(join(tmpdir(), 'job-applier-browser-'))
  const log = join(root, 'log')
  writeFileSync(
    join(root, 'stand-in'),
    `#!${process.execPath} --no-env-file
const fs=require('node:fs')
if(process.argv[2]==='archive')process.exit(0)
let asks=${JSON.stringify(asks)}
let servers=${JSON.stringify(servers)}
const thread={id:'${threadId}'},turn={id:'turn',status:'completed'}
const emit=m=>console.log(JSON.stringify(m))
const next=()=>{
 const ask=asks.shift()
 if(ask?.method==='item/completed'){emit(ask);return next()}
 if(ask)return emit({id:'ask',...ask})
 emit({method:'item/completed',params:{threadId:thread.id,turnId:'turn',item:{type:'agentMessage',text:${JSON.stringify(answer)}}}})
 emit({method:'turn/completed',params:{threadId:thread.id,turn}})
}
require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
 fs.appendFileSync(${JSON.stringify(log)},line+'\\n')
 const {id,method,params}=JSON.parse(line)
 if(id==='ask')return next()
 if(!id)return
 if(method==='config/read')return emit({id,result:{config:{mcp_servers:servers}}})
 if(method.startsWith('thread/')&&params.config&&${merges})
  for(const [name,given] of Object.entries(params.config.mcp_servers))servers[name]={...servers[name],...given}
 if(method==='mcpServerStatus/list'){
  const data=Object.entries(servers).filter(([name])=>name===params.serverName).map(([name,{enabled}])=>
   ({name,runtimeStatus:enabled===false?'disabled':'connected',tools:enabled===false?{}:{call_app_tool:{}}}))
  return emit({id,result:{data}})
 }
 emit({id,result:{thread,turn}})
 if(method==='turn/start'){
  if(!Array.isArray(asks))asks=asks[Object.keys(asks).find(word=>JSON.stringify(params.input).includes(word))]
  next()
 }
})
`,
    { mode: 0o700 },
  )
  process.env.JOB_APPLIER_CODEX_BIN = join(root, 'stand-in')
  t.after(() => {
    process.env.JOB_APPLIER_CODEX_BIN = original
    rmSync(root, { recursive: true, force: true })
  })
  return () =>
    readFileSync(log, 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line))
}

const inTurn = { threadId, turnId: 'turn' }
const call = (tool: string, input: unknown): Ask => ({
  method: 'item/tool/call',
  params: { ...inTurn, tool, arguments: input },
})
const access: Ask = {
  method: 'mcpServer/elicitation/request',
  params: {
    ...inTurn,
    serverName: 'cua_repl',
    mode: 'form',
    message: 'Allow Computer Use to use "Brave Browser"?',
    requestedSchema: { type: 'object' },
  },
}
const steps = (answer: BoundSteps['answer'], handler: BoundSteps['handler'] = 'outreach') => ({
  handler,
  context: {},
  tools: [{ name: 'synthetic_check', description: 'Synthetic.', inputSchema: {} }],
  answer,
})
const request = (changes: Partial<TaskRequest<unknown>> = {}): TaskRequest<unknown> => ({
  taskId: crypto.randomUUID(),
  capability: 'browser.act',
  prompt: 'synthetic prompt',
  schema: z.union([Blocked, z.object({ ok: z.boolean() })]),
  effort: 'medium',
  tools: [],
  deadlineMs: 10_000,
  signal: new AbortController().signal,
  ...changes,
})

async function setup(t: TestContext) {
  const kysely = await database()
  t.after(() => kysely.destroy())
  return { kysely, queue: taskQueue(kysely), provider: codexProvider({ kysely }) }
}

void test('a browser turn asks for leave through its steps and reports to its thread', async (t) => {
  const { provider } = await setup(t)
  const failed = {
    method: 'item/completed',
    params: {
      ...inTurn,
      item: {
        type: 'mcpToolCall',
        server: 'cua_repl',
        status: 'failed',
        error: { message: 'Allow access to file URLs' },
      },
    },
  }
  const sent = browserStandIn(t, [access, failed, call('synthetic_check', { sample: 1 })])
  const seen: unknown[] = []
  let verified = 0
  const task = request({
    steps: steps(async (given) => {
      seen.push(given)
      return { sendAllowed: true }
    }),
    thread: {
      title: 'Synthetic',
      opened: async (id) => void seen.push(id),
      verify: async () => void (verified += 1),
      acted: async (issue) => void seen.push(issue),
    },
  })
  await provider.start(task)
  const result = await provider.collect(task.taskId, task.schema)
  assert.ok(result.ok)
  assert.deepEqual(result.value, { ok: true })
  assert.deepEqual(seen, [
    threadId,
    'fileAccess',
    { name: 'synthetic_check', input: { sample: 1 } },
  ])
  assert.equal(verified, 2, 'before the turn and before the browser was granted')
  const replies = sent().filter(({ id }) => id === 'ask')
  assert.equal(replies[0].result.action, 'accept')
  assert.match(JSON.stringify(replies[1]), /sendAllowed/)
  const { params } = sent().find(({ method }) => method === 'thread/start')
  assert.deepEqual(
    params.dynamicTools.map((tool: { name: string }) => tool.name),
    ['synthetic_check'],
  )
  assert.match(params.developerInstructions, /sendAllowed:true/)
})

void test('a job’s thread is resumed, and its first turn already has the form’s tools', async (t) => {
  const { provider } = await setup(t)
  const sent = browserStandIn(t, [])
  const thread = { title: 'Synthetic', opened: async () => {}, verify: async () => {} }
  await provider.start(request({ capability: 'browser.read', thread }))
  await provider.start(request({ capability: 'browser.read', thread: { ...thread, id: threadId } }))
  const starts = sent().filter(({ method }) => method === 'thread/start')
  assert.equal(starts.length, 1)
  assert.ok(Array.isArray(starts[0].params.dynamicTools))
  assert.ok(
    sent().some(({ method, params }) => method === 'thread/resume' && params.threadId === threadId),
  )
})

void test('a browser turn, new or resumed, runs without the app’s tools or it does not run', async (t) => {
  const { provider } = await setup(t)
  const servers = { 'job-applier': { command: 'x' }, notes: { command: 'x' }, cua_repl: {} }
  const thread = { title: 'Synthetic', opened: async () => {}, verify: async () => {} }
  for (const id of [undefined, threadId]) {
    const sent = browserStandIn(t, [], undefined, { servers })
    const task = request({ thread: { ...thread, id } })
    await provider.start(task)
    assert.deepEqual(await provider.check(task.taskId), { state: 'ready' })
    const { params } = sent().find(({ method }) => /^thread\/(start|resume)$/.test(method))
    assert.deepEqual(params.config.mcp_servers, {
      'job-applier': { command: '/usr/bin/false', enabled: false },
      notes: { enabled: false },
    })
  }
  // A program that does not honour the setting says so, and the model is never asked.
  const sent = browserStandIn(t, [], undefined, { servers, merges: false })
  const task = request()
  await provider.start(task)
  const state = await provider.check(task.taskId)
  assert.ok(state.state === 'failed')
  assert.deepEqual([state.error.code, state.error.effects], ['unavailable', 'none'])
  assert.ok(!sent().some(({ method }) => method === 'turn/start'))
})

void test('two browser turns run at once, each in a program of its own with its own calls', async (t) => {
  const { provider } = await setup(t)
  browserStandIn(t, [call('synthetic_check', {})])
  let arrive = () => {}
  const both = new Promise<void>((done) => (arrive = done))
  const seen: string[] = []
  // The first call is answered only once the second turn has asked too.
  const turn = (name: string) =>
    request({
      steps: steps(async () => {
        if (seen.push(name) === 2) arrive()
        await both
        return {}
      }),
    })
  const tasks = [turn('one'), turn('two')]
  await Promise.all(tasks.map((task) => provider.start(task)))
  assert.deepEqual(seen.sort(), ['one', 'two'])
  for (const { taskId } of tasks) assert.deepEqual(await provider.check(taskId), { state: 'ready' })
})

void test('a worker’s own reason, and one that a step gives, are answers', async (t) => {
  const { provider } = await setup(t)
  const task = request()
  browserStandIn(t, [], '{"blocked":"tab"}')
  await provider.start(task)
  const own = await provider.collect(task.taskId, task.schema)
  assert.deepEqual(own.ok && own.value, { blocked: 'tab' })
  browserStandIn(t, [call('synthetic_check', {})])
  const refused = request({ steps: steps(() => Promise.reject(new Error('review'))) })
  await provider.start(refused)
  const given = await provider.collect(refused.taskId, refused.schema)
  assert.deepEqual(given.ok && given.value, { blocked: 'review' })
})

void test('in the app’s own browser a reason to stop counts only after a call', async (t) => {
  const { provider, queue } = await setup(t)
  const own = (moves: number, answer: object = {}) => ({
    ...request({ steps: steps(async () => answer, 'browser') }),
    browser: { use: 'background' as const, again: '{}', moves },
  })
  const end = async (task: TaskRequest<unknown>) => {
    await provider.start(task)
    const row = (await queue.read(task.taskId))!
    return [row.state, row.errorCode, row.errorEffects, !!row.request, row.answer]
  }
  const sent = browserStandIn(
    t,
    { quiet: [], asks: [call('synthetic_check', {})] },
    '{"blocked":"browser"}',
  )
  const outcomes = [
    // It is asked again twice at most, and then ends as an unusable answer without effects.
    [own(0), 'quiet', ['failed', 'no_browser', 'none', true, null]],
    [own(2), 'quiet', ['failed', 'invalid_output', 'none', false, null]],
    [own(0), 'asks', ['answered', null, null, false, '{"blocked":"review"}']],
    [
      own(0, { stop: true, blocked: 'browser' }),
      'asks',
      ['failed', 'no_browser', 'none', true, null],
    ],
  ] as const
  await Promise.all(
    outcomes.map(async ([task, prompt, expected]) =>
      assert.deepEqual(await end({ ...task, prompt }), expected, prompt),
    ),
  )
  const { params } = sent().find(({ method }) => method === 'thread/start')
  assert.match(params.developerInstructions, /`exec`.*JSON\.parse\(await tools\.browser_open/)
  // One look at a page that may still fill in is not enough to give up a send.
  const sends = (prompt: string, moves: number, answer = {}) => {
    const task = { ...own(moves, answer), prompt }
    const tool = (name: string) => ({ ...task.steps!.tools[0], name })
    const tools = ['browser_open', 'browser_read', 'browser_click'].map(tool)
    return { ...task, steps: { ...task.steps!, tools, context: { kind: 'outreach' } } }
  }
  const asked = ['failed', 'no_browser', 'none', true, null]
  const believed = ['answered', null, null, false, '{"blocked":"review"}']
  const cases = [
    [['browser_open'], 0, {}, asked],
    [['browser_open'], 2, {}, believed],
    [['browser_open', 'browser_read'], 0, {}, believed],
    [['browser_click'], 0, {}, believed],
    // The app itself found a check, so nobody looks again.
    [['browser_open'], 0, { stop: true, blocked: 'review' }, believed],
  ] as const
  const made = cases.map(([calls], i) => ['case-' + i, calls.map((name) => call(name, {}))])
  browserStandIn(t, Object.fromEntries(made), '{"blocked":"review"}')
  await Promise.all(
    cases.map(async ([calls, moves, answer, ends], i) =>
      assert.deepEqual(await end(sends('case-' + i, moves, answer)), ends, calls.join() + moves),
    ),
  )
})

void test('a call no step knows ends the turn, which may have had effects and is not repeated', async (t) => {
  const { provider } = await setup(t)
  const sent = browserStandIn(t, [call('another_tool', {})])
  const task = request({ steps: steps(async () => ({})) })
  await provider.start(task)
  await provider.start(task)
  const state = await provider.check(task.taskId)
  assert.ok(state.state === 'failed')
  assert.deepEqual([state.error.code, state.error.effects], ['needs_user', 'possible'])
  assert.equal(sent().filter(({ method }) => method === 'turn/start').length, 1)
})

void test('reading may be asked again after a failure', async (t) => {
  const { provider } = await setup(t)
  browserStandIn(t, [], 'not JSON')
  const task = request({ capability: 'browser.read' })
  await provider.start(task)
  const state = await provider.check(task.taskId)
  assert.ok(state.state === 'failed')
  assert.deepEqual([state.error.code, state.error.effects], ['invalid_output', 'none'])
  browserStandIn(t, [])
  await provider.start(task)
  assert.deepEqual(await provider.check(task.taskId), { state: 'ready' })
})

void test('work that a killed app had begun is not begun again', async (t) => {
  const { provider, kysely } = await setup(t)
  const sent = browserStandIn(t, [])
  const task = request()
  const begun = { taskId: task.taskId, provider: 'codex', kind: 'browser.act', deadlineMs: 10_000 }
  const clock = { now: Date.now() - 20_000 }
  assert.equal(await taskQueue(kysely, () => clock.now).begin(begun), true)
  await provider.start(task)
  assert.throws(sent, /ENOENT/, 'nothing was started')
  assert.deepEqual(await provider.check(task.taskId), { state: 'running' })
  clock.now -= 60_000
  await kysely
    .updateTable('jobApplierAssistantTasks')
    .set({ claimMs: clock.now })
    .where('taskId', '=', task.taskId)
    .execute()
  const state = await provider.check(task.taskId)
  assert.ok(state.state === 'failed')
  assert.deepEqual([state.error.code, state.error.effects], ['unknown_outcome', 'possible'])
  await provider.start(task)
  assert.throws(sent, /ENOENT/)
})

void test('the app calls connectors without a turn', async (t) => {
  const { provider } = await setup(t)
  const root = mkdtempSync(join(tmpdir(), 'job-applier-connector-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  process.env.JOB_APPLIER_CODEX_BIN = join(root, 'stand-in')
  t.after(() => void (process.env.JOB_APPLIER_CODEX_BIN = original))
  writeFileSync(
    join(root, 'stand-in'),
    `#!${process.execPath} --no-env-file
const emit=m=>console.log(JSON.stringify(m))
require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
 const {id,method,params}=JSON.parse(line)
 if(!id)return
 if(method==='turn/start')process.exit(1)
 if(method==='mcpServerStatus/list'&&params.serverName!=='codex_apps')return emit({id,result:{data:[]}})
 if(method==='mcpServerStatus/list')return emit({id,result:{data:[{name:params.serverName,tools:{'synthetic.read':{}}}]}})
 if(method==='mcpServer/tool/call')return emit({id,result:params.tool==='synthetic.read'?{structuredContent:params.arguments}:{isError:true}})
 emit({id,result:{thread:{id:'thread'}}})
})
`,
    { mode: 0o700 },
  )
  const seen = await provider.connectors!(async ({ tools, call }) => [
    Object.keys(tools),
    await call('synthetic.read', { sample: 1 }),
  ])
  assert.deepEqual(seen, [['synthetic.read'], { sample: 1 }])
  await assert.rejects(
    provider.connectors!(({ call }) => call('synthetic.other', {})),
    { message: 'connector' },
  )
})

void test('a turn in the app’s own browser gets its calls and nothing of the person’s', async (t) => {
  const { provider } = await setup(t)
  const sent = browserStandIn(
    t,
    [call('browser_open', { url: 'https://example.org/' })],
    undefined,
    {
      servers: { cua_repl: { command: 'synthetic' } },
    },
  )
  const seen: unknown[] = []
  const task = request({
    steps: {
      handler: 'browser',
      context: { run: 'run', kind: 'form', inner: null },
      tools: [{ name: 'browser_open', description: 'Synthetic.', inputSchema: {} }],
      answer: async (given) => (seen.push(given.name), { text: 'page' }),
    },
    // The thread's earlier turns ran in the other browser, with other calls.
    thread: {
      id: threadId,
      title: 'Synthetic',
      opened: async () => {},
      verify: async () => {},
    },
  })
  await provider.start(task)
  assert.ok((await provider.collect(task.taskId, task.schema)).ok)
  assert.deepEqual(seen, ['browser_open'])
  const log = sent()
  assert.ok(!log.some(({ method }) => method === 'thread/resume'))
  const { params } = log.find(({ method }) => method === 'thread/start')
  assert.equal(params.config.mcp_servers.cua_repl.enabled, false)
  const names = params.dynamicTools.map((tool: { name: string }) => tool.name)
  assert.ok(names.includes('browser_open') && names.includes('approved_form_answers'))
  assert.match(JSON.stringify(log.find(({ method }) => method === 'turn/start')), /own browser/)
})
