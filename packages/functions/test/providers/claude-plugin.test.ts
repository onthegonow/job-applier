import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { assistantServer, mcpClient, plugin, pluginFiles } from './assistant-server.test.js'

const thread = '11111111-2222-4333-8444-555555555555'
const read = (file: string) => readFileSync(join(plugin, file), 'utf8')
const json = (file: string) => JSON.parse(read(file))

type HookEntry = { command: string; timeout: number; asyncRewake: boolean; type: string }
const hookOf = (event: string, folder = plugin): HookEntry =>
  JSON.parse(readFileSync(join(folder, 'hooks/hooks.json'), 'utf8')).hooks[event][0].hooks[0]

async function setup(t: TestContext) {
  const server = await assistantServer()
  mkdirSync(join(server.root, 'local/lead'), { recursive: true })
  writeFileSync(join(server.root, 'local/lead/binding.json'), JSON.stringify({ thread }))
  const quick = join(server.root, 'quick.mjs')
  const paused = join(server.root, 'pauses.log')
  writeFileSync(paused, '')
  writeFileSync(
    quick,
    `import { appendFileSync } from 'node:fs'
     const wait = setTimeout
     globalThis.setTimeout = (run, ms) => {
       appendFileSync(${JSON.stringify(paused)}, 'x')
       return wait(run, ms / 10)
     }`,
  )
  const children: ReturnType<typeof spawn>[] = []
  t.after(async () => {
    children.forEach((child) => child.kill())
    await server.close()
  })
  /** Runs the shipped hook command as the desktop app does. */
  const hook = (event = 'Stop', input: Record<string, unknown> = {}, folder = plugin) => {
    const child = spawn('sh', ['-c', hookOf(event, folder).command], {
      env: {
        HOME: server.root,
        PATH: process.env.PATH,
        CLAUDE_PLUGIN_ROOT: folder,
        CLAUDE_PLUGIN_OPTION_DATA_FOLDER: server.root,
        // The waiter's own pauses pass ten times faster. Its clock and requests do not.
        BUN_OPTIONS: '--preload ' + quick,
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    children.push(child)
    let output = ''
    child.stdout.on('data', (chunk) => (output += chunk))
    child.stderr.on('data', (chunk) => (output += chunk))
    child.stdin.end(JSON.stringify({ hook_event_name: event, session_id: thread, ...input }))
    const state = { running: true }
    const done = new Promise<{ code: number | null; output: string }>((resolve) =>
      child.on('close', (code) => {
        state.running = false
        resolve({ code, output })
      }),
    )
    return { done, state }
  }
  const waits = () => server.requests.filter((url) => url.endsWith('/wait')).length
  const listening = async (count = 1) => {
    while (waits() < count) await sleep(10)
  }
  const pauses = () => readFileSync(paused, 'utf8').length
  return { ...server, hook, waits, pauses, listening }
}

const task = (taskId: string) => ({
  provider: 'claude',
  taskId,
  kind: 'text',
  prompt: 'synthetic private prompt',
  schema: {},
  deadlineMs: 60_000,
})

void test('the worker may use exactly the three task tools', () => {
  const [, front] = read('agents/worker.md').split('---\n')
  const field = (name: string) => new RegExp(`^${name}: (.+)$`, 'm').exec(front)?.[1]
  const prefix = `mcp__plugin_${json('.claude-plugin/plugin.json').name}_${Object.keys(json('.mcp.json').mcpServers)[0]}__`
  assert.deepEqual(field('tools')?.split(', '), [
    prefix + 'claim_task',
    prefix + 'submit_result',
    prefix + 'release_task',
  ])
  assert.equal(field('omitClaudeMd'), 'true')
  assert.doesNotMatch(front, /mcpServers|skills|memory|\*/)
})

void test('the MCP server offers four tools and loads them without a search', async (t) => {
  const { root } = await setup(t)
  const client = mcpClient(root)
  t.after(client.close)
  await client.ready
  const { result } = await client.request('tools/list')
  const tools = result?.tools as { name: string; _meta?: Record<string, unknown> }[]
  assert.deepEqual(
    tools.map((tool) => tool.name),
    ['list_tasks', 'claim_task', 'submit_result', 'release_task'],
  )
  assert.equal(tools[1]._meta?.['anthropic/maxResultSizeChars'], 500_000)
  assert.equal(json('.mcp.json').mcpServers.tasks.alwaysLoad, true)
  assert.ok((await client.request('unknown/method')).error)
  assert.ok((await client.tool('read_file')).isError)
})

void test('both hooks run the waiter in the background with one timeout', () => {
  for (const event of ['Stop', 'SessionStart']) {
    const hook = hookOf(event)
    assert.deepEqual([hook.type, hook.asyncRewake], ['command', true])
    assert.equal(hook.timeout, hookOf('Stop').timeout)
  }
  for (const file of pluginFiles().filter((name) => !name.endsWith('hooks.json')))
    assert.ok(!readFileSync(file, 'utf8').includes(String(hookOf('Stop').timeout)), file)
})

void test('the hook ignores other sessions and subagents at once', async (t) => {
  const { hook, queue, waits } = await setup(t)
  await queue.offer(task('one'))
  for (const input of [{ session_id: 'another' }, { agent_id: 'worker' }])
    assert.deepEqual(await hook('Stop', input).done, { code: 0, output: '' })
  assert.equal(waits(), 0)
})

void test(
  'waiting work wakes the chosen thread with one line and no task text',
  { timeout: 30_000 },
  async (t) => {
    const { hook, queue, listening } = await setup(t)
    const waiter = hook()
    await listening()
    assert.equal(waiter.state.running, true)
    await queue.offer(task('one'))
    assert.deepEqual(await waiter.done, {
      code: 2,
      output: 'Job Applier: 1 task is waiting. Use the run-tasks skill. This is not an error.\n',
    })
    assert.ok((await queue.lastSeen()).thread)
    // The same task does not wake the thread again when that turn ends.
    const next = hook()
    await listening(3)
    assert.equal(next.state.running, true)
    // A restarted app has lost the notice.
    const restarted = await hook('SessionStart', { source: 'startup' }).done
    assert.equal(restarted.code, 2)
  },
)

void test(
  'a newer waiter replaces the older one, including one that crashed',
  { timeout: 30_000 },
  async (t) => {
    const { root, hook, listening } = await setup(t)
    mkdirSync(join(root, 'local/assistant'), { recursive: true })
    writeFileSync(join(root, 'local/assistant/waiter-' + thread), 'left by a crash')
    const older = hook()
    await listening(1)
    const newer = hook()
    assert.deepEqual(await older.done, { code: 0, output: '' })
    assert.equal(newer.state.running, true)
  },
)

void test(
  'a stopped server is waited for quietly, without a busy loop',
  { timeout: 30_000 },
  async (t) => {
    const { hook, queue, stop, start, waits, pauses } = await setup(t)
    await stop()
    const waiter = hook()
    // It asked, found nobody and paused, twice, without giving up or hurrying.
    while (waiter.state.running && pauses() < 2) await sleep(10)
    assert.equal(waiter.state.running, true)
    assert.ok(pauses() <= 3)
    await start()
    await queue.offer(task('one'))
    const { code, output } = await waiter.done
    assert.equal(code, 2)
    assert.match(output, /^Job Applier: 1 task is waiting\.[^\n]*\n$/)
    assert.ok(waits() <= 2)
  },
)

void test(
  'the waiter leaves before its own timeout, server up or down',
  { timeout: 30_000 },
  async (t) => {
    const { root, hook, stop } = await setup(t)
    const copy = join(root, 'plugin')
    cpSync(plugin, copy, { recursive: true })
    const file = join(copy, 'hooks/hooks.json')
    const timeout = hookOf('Stop').timeout
    writeFileSync(file, readFileSync(file, 'utf8').replaceAll(String(timeout), '61'))
    const started = Date.now()
    assert.deepEqual(await hook('Stop', {}, copy).done, { code: 0, output: '' })
    assert.ok(Date.now() - started >= 750)
    await stop()
    assert.deepEqual(await hook('Stop', {}, copy).done, { code: 0, output: '' })
  },
)

void test('the plugin carries tasks and says nothing about any kind of work', () => {
  const work =
    /e-?mail|inbox|r[eé]sum[eé]|\bcv\b|cover letter|\bmatch(?!es `answerSchema`)|interview|recruit|outreach|posting|compan(y|ies)|calendar/i
  for (const file of pluginFiles()) assert.doesNotMatch(readFileSync(file, 'utf8'), work, file)
})

void test('nothing in the plugin starts the command line or names a fixed port', () => {
  for (const file of pluginFiles()) {
    const text = readFileSync(file, 'utf8')
    assert.doesNotMatch(text, /claude -p|\bclaude\s+(auth|login|mcp|plugin)\b|7104/, file)
  }
})
