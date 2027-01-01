import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { test, type TestContext } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { setMachineForTests } from '../../src/providers/detect.js'
import { ourServer } from '../../src/providers/adapters/codex-servers.js'
import { claudePlugin, downloadedPrograms } from '../../src/providers/adapters/claude-plugin.js'
import { codexPlugin } from '../../src/providers/adapters/codex-plugin.js'
import {
  appFolders,
  updateStep,
  carriedFiles,
  liveFiles,
  pluginSources,
} from '../../src/providers/adapters/plugin-files.js'
import {
  pluginContents,
  unusualFolder,
  type AssistantPlugin,
} from '../../src/providers/adapters/plugin-tools.js'
import { shareTaskBrowser } from '../../src/job-applier/use-browser.js'
import { chooseAssistant, setUnasked } from '../../src/providers/settings.js'
import { taskQueue } from '../../src/providers/task-queue.js'
import { accessFile, assistantAccess } from '../../src/providers/task-access.js'
// @ts-expect-error The plugin ships plain JavaScript.
import * as shipped from '../../../../integrations/claude-desktop/scripts/job-applier.mjs'
import { generated, pluginVersion, sharedRules } from '../../../../integrations/main-thread.js'
import {
  assistantServer,
  bindTo,
  chatGptPlugin,
  mcpClient,
  plugin,
  pluginFiles,
} from '../lib/fixtures/assistant-server.js'

const { appOf, apps, chooseApp } = shipped
const thread = '11111111-2222-4333-8444-555555555555'
const read = (file: string) => readFileSync(join(plugin, file), 'utf8')
const json = (file: string) => JSON.parse(read(file))

type HookEntry = {
  command: string
  timeout: number
  asyncRewake: boolean
  type: string
}
const hookOf = (event: string, folder = plugin): HookEntry =>
  JSON.parse(readFileSync(join(folder, 'hooks/hooks.json'), 'utf8')).hooks[event][0].hooks[0]

/** The waiter's own pauses pass 25 times faster and are counted. Its clock and requests do not. */
function quickPauses(root: string) {
  const quick = join(root, 'quick.mjs')
  const paused = join(root, 'pauses.log')
  writeFileSync(paused, '')
  writeFileSync(
    quick,
    `import { appendFileSync } from 'node:fs'
     const wait = setTimeout
     globalThis.setTimeout = (run, ms) => {
       appendFileSync(${JSON.stringify(paused)}, 'x')
       return wait(run, ms / 25)
     }`,
  )
  const env = { BUN_OPTIONS: '--preload ' + quick }
  return { env, pauses: () => readFileSync(paused, 'utf8').length }
}

async function setup(t: TestContext) {
  const server = await assistantServer()
  await bindTo(server.db, 'claude', { thread })
  const quick = quickPauses(server.root)
  const children: ReturnType<typeof spawn>[] = []
  t.after(async () => {
    children.forEach((child) => child.kill())
    await server.close()
  })
  /** Runs the shipped hook command as the desktop app does. */
  const hook = (
    event = 'Stop',
    input: Record<string, unknown> = {},
    folder = plugin,
    env: Record<string, string> = {},
  ) => {
    const child = spawn('sh', ['-c', hookOf(event, folder).command], {
      env: {
        HOME: server.root,
        PATH: process.env.PATH,
        CLAUDE_PLUGIN_ROOT: folder,
        JOB_APPLIER_ROOT: server.root,
        ...quick.env,
        ...env,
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
  return { ...server, hook, waits, pauses: quick.pauses, listening }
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

/** Writes a plugin's files as the app installs them, and returns the plugin's own folder. */
function installedFolder(root: string, from: AssistantPlugin) {
  for (const [name, text] of Object.entries(pluginContents(from)!)) {
    mkdirSync(join(root, 'installed', name, '..'), { recursive: true })
    writeFileSync(join(root, 'installed', name), text)
  }
  return join(root, 'installed', from.source.folder)
}

/** The ChatGPT plugin, and its server's command as that app starts it. */
function installedPlugin(root: string) {
  const folder = installedFolder(root, codexPlugin())
  const { mcpServers } = JSON.parse(readFileSync(join(folder, 'mcp.json'), 'utf8'))
  const [[name, server]] = Object.entries(mcpServers) as [
    string,
    {
      type: string
      command: string
      args: string[]
      env: Record<string, string>
    },
  ][]
  const args = server.args.map((arg) => arg.replace('${PLUGIN_ROOT}', folder))
  return { name, server: { ...server, args } }
}

void test('the ChatGPT plugin gives a main thread the app’s tools and its updates, nothing for workers', async (t) => {
  const { root, db, queue, requests } = await setup(t)
  const { name, server: command } = installedPlugin(root)
  // The turns that the app starts turn off the server of this name. See codex-servers.ts.
  assert.equal(name, ourServer)
  // That app accepts only a bare program name, and only a local server keeps all on this Mac.
  assert.deepEqual([command.type, command.command], ['stdio', 'env'])
  assert.deepEqual([command.args[0], command.env.JOB_APPLIER_ROOT], [process.execPath, root])
  const client = mcpClient(root, command)
  t.after(client.close)
  await client.ready
  client.notify('notifications/initialized')
  const { result } = await client.request('tools/list')
  const tools = result?.tools as {
    name: string
    annotations: Record<string, boolean>
  }[]
  // Only reading and the check may run with nobody there. The assistant asks the person first
  // before the others.
  assert.deepEqual(
    tools.map(({ name, annotations }) => [
      name,
      annotations.readOnlyHint,
      annotations.destructiveHint,
    ]),
    [
      ['poll_updates', true, undefined],
      ['acknowledge_updates', false, false],
      ['read_main_thread', true, undefined],
      ['bind_main_thread', false, true],
      ['release_main_thread', false, true],
      ['use_app', false, false],
      ['list_app_tools', true, undefined],
      ['call_app_tool', false, true],
    ],
  )
  for (const name of ['list_tasks', 'claim_task', 'task_step', 'submit_result', 'release_task'])
    assert.match((await client.tool(name)).text, /unknown/i)

  await db
    .insertInto('jobApplierEvents')
    .values({ eventKey: 'one', kind: 'workflow', summary: 'Synthetic update', occurredAt: 1 })
    .execute()
  const as = (id: string) => ({ 'x-codex-turn-metadata': { thread_id: id } })
  for (const meta of [undefined, as('another')])
    assert.match((await client.tool('poll_updates', { thread }, meta)).text, /not the designated/)
  const before = requests.length
  const { events } = JSON.parse((await client.tool('poll_updates', {}, as(thread))).text)
  assert.equal(events.at(-1).summary, 'Synthetic update')
  assert.deepEqual(requests.slice(before), ['/api/assistant/updates/poll'])
  const last = events.at(-1).sequence
  const wrong = await client.tool('acknowledge_updates', { sequence: last + 1 }, as(thread))
  assert.match(wrong.text, /last delivered/)
  const done = await client.tool('acknowledge_updates', { sequence: last }, as(thread))
  assert.deepEqual(JSON.parse(done.text), { acknowledged: last, more: false })
  assert.deepEqual(JSON.parse((await client.tool('poll_updates', {}, as(thread))).text).events, [])
})

/** The calls of a main-thread tool, with what the assistant itself says of the turn. */
async function threads(t: TestContext) {
  const server = await setup(t)
  await server.db.deleteFrom('jobApplierMainThread').execute()
  const chatGpt = mcpClient(server.root, installedPlugin(server.root).server)
  t.after(chatGpt.close)
  await chatGpt.ready
  const claude = async (session?: string) => {
    const { tasks } = json('.mcp.json').mcpServers
    const client = mcpClient(server.root, {
      ...tasks,
      env: { ...tasks.env, ...(session && { CLAUDE_CODE_SESSION_ID: session }) },
    })
    t.after(client.close)
    await client.ready
    return client.tool
  }
  const as =
    (thread_id?: string, turn: object = {}) =>
    (name: string, input = {}) =>
      chatGpt.tool(name, input, { 'x-codex-turn-metadata': { thread_id, ...turn } })
  const saved = async () =>
    (await server.db.selectFrom('jobApplierMainThread').selectAll().executeTakeFirst()) ?? null
  return { ...server, as, claude, saved, client: chatGpt }
}
const other = '22222222-3333-4444-8555-666666666666'
const answer = ({ text, isError }: { text: string; isError: boolean }) => {
  assert.equal(isError, false, text)
  return JSON.parse(text)
}

type Threads = Awaited<ReturnType<typeof threads>>

async function chatGptTakesAndGives({ access, as, saved }: Threads) {
  const here = as(thread)
  const unbound = answer(await here('read_main_thread'))
  assert.deepEqual([unbound.mainThread, unbound.isThisThread], [null, false])
  assert.match(unbound.next, /Should this thread be your main job application manager\?/)
  // The rules for the app's pages come from the app, so a plugin older than it has the newest.
  const { address, rules } = unbound.pages
  assert.equal(address, new URL(access.url).origin + '/app')
  for (const rule of [
    /your own built-in browser, in the background/,
    /Never use mouse, keyboard or screen control/,
    /`openPage` through call_app_tool, once/,
    /Only `open` means that it shows/,
    /one item and one question at a time, and wait for each answer/,
  ])
    assert.match(rules, rule)
  assert.ok(!JSON.stringify(unbound).includes(access.token))
  assert.match((await here('poll_updates')).text, /Should this thread be your main/)
  assert.equal(await saved(), null, 'asking binds nothing')

  const bound = answer(await here('bind_main_thread'))
  assert.equal(bound.schedule.everyMinutes, 15)
  const guide = readFileSync(join(plugin, '../../INBOX-WORKFLOW.md'), 'utf8')
  assert.ok(guide.includes('> ' + bound.schedule.prompt + '\n'), 'both give the same prompt')
  assert.equal(answer(await here('read_main_thread')).mainThread.state, 'no_heartbeat')
  const named = answer(await here('bind_main_thread', { automation: 'job-applier-check' }))
  assert.deepEqual([named.schedule, named.automation], [null, 'job-applier-check'])
  assert.deepEqual(answer(await here('poll_updates')).events, [])
  const now = answer(await here('read_main_thread'))
  assert.deepEqual([now.isThisThread, now.mainThread.state], [true, 'checking'])
  assert.deepEqual(now.pages, unbound.pages)
  assert.equal(now.mainThread.assistant, 'codex')

  // Another thread takes over only when the person agreed there.
  const there = as(other)
  assert.match((await there('bind_main_thread')).text, /whether this thread should replace it/)
  assert.match((await there('release_main_thread')).text, /not the main thread/)
  const { cursor, thread: kept } = (await saved())!
  assert.equal(kept, thread)
  const taken = answer(await there('bind_main_thread', { replace: true }))
  assert.deepEqual(taken.replaced, { assistant: 'ChatGPT', automation: 'job-applier-check' })
  const taken2 = (await saved())!
  assert.deepEqual([taken2.thread, taken2.cursor], [other, cursor])
  assert.match((await here('poll_updates')).text, /not the designated/)
  answer(await there('release_main_thread'))
  const left = (await saved())!
  assert.deepEqual([left.thread, left.cursor], [null, cursor], 'the next one goes on from here')
}

async function nobodyElseCan({ as, claude, client, saved }: Threads) {
  const unknown = /did not say which thread/
  const refused: [RegExp, () => Promise<{ text: string; isError: boolean }>][] = [
    // The model cannot say which thread it is in.
    [unknown, () => client.tool('bind_main_thread', { thread, caller: { thread } })],
    [unknown, () => as(undefined)('bind_main_thread')],
    [unknown, () => as('not-a-thread')('bind_main_thread')],
    [unknown, async () => (await claude())('bind_main_thread')],
    ...[
      { subagent_kind: 'thread_spawn' },
      { parent_thread_id: other },
      { thread_source: 'guardian_review' },
    ].map((turn) => [/Only the thread/, () => as(thread, turn)('bind_main_thread')] as const),
    [
      /scheduled check cannot/,
      () => as(thread, { turn_trigger: 'automation_heartbeat_scheduled' })('bind_main_thread'),
    ],
    // The app's own message starts a turn too.
    [/scheduled check cannot/, () => as(thread, { turn_trigger: 'queue' })('bind_main_thread')],
    [
      /Nobody may be here/,
      () => as(thread, { turn_trigger: 'queue' })('call_app_tool', { name: 'setPause' }),
    ],
    [
      /not the ID/,
      async () => (await claude(thread))('bind_main_thread', { automation: 'job-applier-check' }),
    ],
  ].map(([why, call]) => [why, call] as never)
  for (const [why, call] of refused) assert.match((await call()).text, why)
  assert.equal(await saved(), null)
}

async function claudeNeedsNoSchedule({ as, claude, saved, queue }: Threads) {
  answer(await as(other)('bind_main_thread', { automation: 'job-applier-check' }))
  const here = await claude(thread)
  const bound = answer(await here('bind_main_thread', { replace: true }))
  assert.deepEqual([bound.schedule, bound.automation], [null, null])
  assert.match(bound.next, /scheduled task job-applier-check/)
  const { thread: main, automation, wake } = (await saved())!
  assert.deepEqual([main, automation, wake], [thread, null, 'plugin'])
  // Its own calls show that it is there, long before a turn ends and its waiter starts.
  assert.equal(answer(await here('read_main_thread')).mainThread.state, 'checking')
  assert.equal(await queue.threadSeen(), null)
  const heard = async (call: () => Promise<unknown>) => {
    const before = await queue.calledAt('claude')
    await sleep(2)
    await call()
    return (await queue.calledAt('claude')) !== before
  }
  assert.ok(await queue.calledAt('codex'), 'and those of ChatGPT did the same')
  assert.equal(await heard(() => here('list_app_tools')), true)
  assert.equal(await heard(() => here('call_app_tool', { name: 'none' })), false, 'it was refused')
  const another = await claude(other)
  assert.equal(await heard(() => another('list_app_tools')), false, 'another chat is not this one')
}

void test('only a person’s own thread of either assistant becomes the main one, on a yes', async (t) => {
  const kit = await threads(t)
  await nobodyElseCan(kit)
  assert.equal(await kit.queue.calledAt('codex'), null)
  await chatGptTakesAndGives(kit)
  await claudeNeedsNoSchedule(kit)
})

/** An app of any version that publishes its code, as `assistantAccess` does. */
async function publishingApp(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'job-applier-live-'))
  const app = { wants: '', asked: [] as string[], during: null as (() => void) | null }
  const server = createServer((req, res) => {
    const sent = String(req.headers['x-job-applier-plugin'])
    app.asked.push(sent)
    app.during?.()
    app.during = null
    if (sent === app.wants) return res.end(JSON.stringify({ from: sent, tasks: [] }))
    res.statusCode = 426
    res.end(JSON.stringify({ message: updateStep(sent, 'Job Applier') }))
  })
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  t.after(() => {
    server.close()
    rmSync(root, { recursive: true, force: true })
  })
  const { port } = server.address() as AddressInfo
  const live = (version: string) => join(root, 'local/assistant-plugin/live', version)
  const publish = (version: string, edit = (text: string) => text) => {
    mkdirSync(live(version), { recursive: true })
    const files: Record<string, string> = {}
    for (const [name, source] of Object.entries(liveFiles)) {
      const from = readFileSync(join(plugin, '../..', source), 'utf8')
      const text = edit(from.replace(`version: '${pluginVersion}'`, `version: '${version}'`))
      writeFileSync(join(live(version), name), text)
      files[name] = createHash('sha256').update(text).digest('hex')
    }
    const access = { url: `http://127.0.0.1:${port}/api`, token: 'synthetic' }
    const named = { ...access, plugin: { folder: version, files } }
    writeFileSync(join(root, 'local/assistant-access.json'), JSON.stringify(named))
  }
  return { root, app, live, publish }
}

void test('an open chat of either assistant goes on across updates of the app', async (t) => {
  const goesOn = async (chatGpt: boolean) => {
    const { root, app, live, publish } = await publishingApp(t)
    const [a, b, c, d, e] = ['8.0.0', '8.0.1', '8.0.2', '8.0.3', '8.0.4']
    app.wants = a
    publish(a)
    // The plugin's own files are of another version than every app here.
    const server = join(plugin, 'scripts/tasks-server.mjs')
    const client = mcpClient(
      root,
      chatGpt ? { command: process.execPath, args: [server, '--main-thread'] } : undefined,
    )
    t.after(client.close)
    const { result } = await client.ready
    assert.equal((result?.serverInfo as { version: string }).version, a)
    await client.request('tools/list')
    const from = async () => answer(await client.tool('list_app_tools')).from
    assert.equal(await from(), a)

    app.wants = b
    publish(b)
    rmSync(live(a), { recursive: true })
    assert.equal(await from(), b)
    assert.deepEqual(app.asked, [a, b], 'nothing was refused on the way')

    // The app is replaced while it is being asked.
    app.during = () => {
      app.wants = c
      publish(c)
    }
    assert.equal(await from(), c)
    assert.deepEqual(app.asked.slice(2), [b, c])

    // Half of the next files: the last good code answers, and says what to do if it is refused.
    app.wants = d
    publish(d)
    const file = join(live(d), 'job-applier.mjs')
    const whole = readFileSync(file)
    for (const spoil of [() => writeFileSync(file, whole.subarray(0, 900)), () => rmSync(file)]) {
      spoil()
      const { result: refused } = await client.request('tools/call', { name: 'list_app_tools' })
      assert.equal(refused?.isError, true)
      assert.match(JSON.stringify(refused), /missing or damaged.* version 8\.0\.2 .*open it again/)
      app.wants = c
      assert.equal(await from(), c)
      app.wants = d
    }
    writeFileSync(file, whole)
    assert.equal(await from(), d, 'and it goes on once they are whole')
    assert.deepEqual(client.notices, [])

    // A changed tool is named to the assistant, and called only once it was read again.
    app.wants = e
    publish(e, (text) => text.replace("text('The name of the tool, as", "text('Its name, as"))
    assert.equal(await from(), e, 'a tool that stayed the same still works')
    assert.deepEqual(client.notices, ['notifications/tools/list_changed'])
    const before = app.asked.length
    const changed = await client.tool('call_app_tool', { name: 'x' })
    assert.match(changed.text, /changed this tool.*start a new chat/)
    assert.equal(app.asked.length, before)
    await client.request('tools/list')
    assert.equal((await client.tool('call_app_tool', { name: 'x' })).isError, false)
    assert.equal(client.notices.length, 1)
  }
  await Promise.all([goesOn(false), goesOn(true)])
})

void test('the app publishes the code of its own version, once, and repairs it', async (t) => {
  const { root, access } = await setup(t)
  const live = join(root, 'local/assistant-plugin/live')
  const { folder, files } = access.plugin!
  assert.ok(folder.startsWith(pluginVersion + '-'))
  assert.deepEqual(Object.keys(files), Object.keys(liveFiles))
  for (const [name, source] of Object.entries(liveFiles)) {
    const text = readFileSync(join(plugin, '../..', source), 'utf8')
    assert.equal(readFileSync(join(live, folder, name), 'utf8'), text)
    // It is loaded alone, so it may import nothing else of the plugin.
    for (const [, file] of text.matchAll(/from '\.\/([^']+)'/g)) assert.ok(file in liveFiles, file)
  }
  mkdirSync(join(live, '0.1.0-old'))
  rmSync(join(live, folder, 'tasks.mjs'))
  const file = join(root, 'local/assistant-access.json')
  writeFileSync(file, JSON.stringify({ ...access, plugin: undefined }))
  assert.deepEqual(assistantAccess(), access, 'the token stays')
  assert.deepEqual(readdirSync(live), [folder])
  assert.ok(existsSync(join(live, folder, 'tasks.mjs')))
})

/** A home folder where the usual app and the release candidate both run. */
async function twoApps(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), 'job-applier-two-apps-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const asked: Record<string, string[]> = { dev: [], rc: [] }
  /** The apps that want another version of the plugin. */
  const refusing = new Set<string>()
  const folder = (app: keyof typeof appFolders) =>
    join(home, 'Library/Application Support', appFolders[app], 'Data')
  for (const app of ['dev', 'rc'] as const) {
    const server = createServer((req, res) => {
      asked[app].push(req.url!)
      if (refusing.has(app)) {
        res.statusCode = 426
        return res.end(JSON.stringify({ message: updateStep('0.4.0', appFolders[app]) }))
      }
      res.end(JSON.stringify({ app, chosen: true, waiting: 1 }))
    })
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
    t.after(() => server.close())
    const { port } = server.address() as AddressInfo
    mkdirSync(join(folder(app), 'local'), { recursive: true })
    const access = { url: `http://127.0.0.1:${port}/api`, token: app }
    writeFileSync(join(folder(app), 'local/assistant-access.json'), JSON.stringify(access))
  }
  return { home, asked, folder, refusing }
}

void test('a chat’s own choice of app comes before the one for the Mac, and a named folder before both', async (t) => {
  const { home, folder } = await twoApps(t)
  const root = (chats: string[], env = {}) => appOf(chats, { env, home }).root
  assert.deepEqual(apps, appFolders)
  assert.equal(root([thread]), folder('dev'))
  chooseApp('rc', other, { home })
  assert.deepEqual([root([thread]), root([other])], [folder('dev'), folder('rc')])
  assert.equal(root([thread, other]), folder('rc'), 'a helper follows the chat that started it')
  chooseApp('rc', undefined, { home })
  chooseApp('dev', other, { home })
  assert.deepEqual([root([thread]), root([other])], [folder('rc'), folder('dev')])
  assert.equal(root([thread], { JOB_APPLIER_ROOT: '/named' }), '/named')

  // A choice that cannot be read never falls back to the real data.
  const choices = join(folder('dev'), '../plugin-targets')
  for (const damaged of ['', '{"target":"real"}']) {
    writeFileSync(join(choices, thread + '.json'), damaged)
    assert.throws(() => root([thread]), /does not name an app/)
  }
  assert.throws(() => chooseApp('rc', '../escape', { home }), /which chat/)
  for (let i = 0; i < 205; i++) chooseApp('rc', `chat-${i}`, { home })
  assert.equal(readdirSync(choices).length, 200)

  // An installed plugin is only held to a folder that it could not find itself.
  assert.equal(unusualFolder(folder('dev'), home), null)
  assert.equal(unusualFolder(folder('rc'), home), null)
  assert.equal(unusualFolder('/elsewhere', home), '/elsewhere')
})

void test('two chats of either assistant use different apps at the same time', async (t) => {
  const { home, asked, folder, refusing } = await twoApps(t)
  const free = { JOB_APPLIER_ROOT: '' }
  const from = async (client: ReturnType<typeof mcpClient>, meta?: object) => {
    const { result } = await client.request('tools/call', { name: 'read_main_thread', _meta: meta })
    const [answer, note] = (result as { content: { text: string }[] }).content
    return [JSON.parse(answer.text).app, /release candidate/.test(note?.text ?? '')]
  }
  // Both plugins as the usual app installs them, which leaves the choice to each chat.
  const before = process.env.JOB_APPLIER_ROOT
  process.env.JOB_APPLIER_ROOT = folder('dev')
  setMachineForTests({ env: {}, home, exists: () => false })
  const { server: command } = installedPlugin(home)
  const claude = installedFolder(home, claudePlugin())
  setMachineForTests(null)
  if (before === undefined) delete process.env.JOB_APPLIER_ROOT
  else process.env.JOB_APPLIER_ROOT = before
  // ChatGPT: one server and two threads.
  const chatGpt = mcpClient(home, { ...command, env: { ...command.env, ...free } })
  t.after(chatGpt.close)
  const as = (thread_id: string, turn = {}) => ({
    'x-codex-turn-metadata': { thread_id, ...turn },
  })
  const scheduled = as(other, { turn_trigger: 'automation' })
  assert.ok((await chatGpt.tool('use_app', { target: 'rc' }, scheduled)).isError)
  assert.ok((await chatGpt.tool('use_app', { target: 'rc' })).isError)
  assert.match((await chatGpt.tool('use_app', { target: 'rc' }, as(other))).text, /candidate/)
  assert.deepEqual(
    await Promise.all([
      from(chatGpt, as(thread)),
      from(chatGpt, as(other)),
      from(chatGpt, as('helper', { parent_thread_id: other })),
    ]),
    [
      ['dev', false],
      ['rc', true],
      ['rc', true],
    ],
  )
  // Claude: a server for each session, and hooks that say the session themselves.
  const args = [join(claude, 'scripts/run.sh'), 'tasks-server']
  const session = (id: string) => {
    const client = mcpClient(home, {
      command: 'sh',
      args,
      env: { ...free, CLAUDE_CODE_SESSION_ID: id },
    })
    t.after(client.close)
    return client
  }
  const [real, candidate] = [session(thread), session('candidate')]
  refusing.add('rc')
  const warned = JSON.parse((await candidate.tool('use_app', { target: 'rc' })).text)
  assert.match(
    warned.warning,
    /^The choice is saved, but Job Applier RC .*in Job Applier RC's setup/,
  )
  refusing.clear()
  const taken = JSON.parse((await candidate.tool('use_app', { target: 'rc' })).text)
  assert.deepEqual([taken.target, taken.warning], ['rc', undefined])
  const { text } = await candidate.tool('read_main_thread')
  assert.match(text, /"target":"rc","appName":"Job Applier RC"/)
  const step = await candidate.request('tools/call', { name: 'task_step' })
  assert.doesNotMatch(JSON.stringify(step), /candidate/, 'a worker is told nothing of the app')
  assert.deepEqual(await Promise.all([from(real), from(candidate)]), [
    ['dev', false],
    ['rc', true],
  ])
  const waited = () =>
    ['dev', 'rc'].map((app) => asked[app].filter((url) => /wait$/.test(url)).length)
  const hook = (session_id: string) =>
    new Promise<string>((done) => {
      const child = spawn('sh', ['-c', hookOf('Stop', claude).command], {
        env: { HOME: home, PATH: process.env.PATH, CLAUDE_PLUGIN_ROOT: claude },
      })
      let said = ''
      child.stderr.on('data', (chunk) => (said += chunk))
      child.on('close', () => done(said))
      child.stdin.end(JSON.stringify({ hook_event_name: 'Stop', session_id }))
    })
  assert.match(await hook('candidate'), /^Job Applier RC \(release candidate\): 1 task/)
  assert.deepEqual(waited(), [0, 1])
  assert.match(await hook(thread), /^Job Applier: 1 task/)
  assert.deepEqual(waited(), [1, 1])
})

void test('the Mac app carries both whole plugins, and every file that their programs import', () => {
  const repo = join(plugin, '../..')
  const { resources } = JSON.parse(
    readFileSync(join(repo, 'apps/app/src-tauri/tauri.macos.conf.json'), 'utf8'),
  ).bundle
  for (const file of carriedFiles) assert.equal(resources['../../../' + file], file)
  for (const file of [...pluginFiles(), ...pluginFiles(chatGptPlugin)])
    assert.ok(carriedFiles.includes(relative(repo, file)), file)
  for (const { files } of Object.values(pluginSources))
    for (const [name, source] of Object.entries(files).filter(([name]) => name.endsWith('.mjs')))
      for (const [, file] of readFileSync(join(repo, source), 'utf8').matchAll(
        /from '\.\/([^']+)'/g,
      ))
        assert.ok(join(name, '..', file) in files, file)
})

void test('Claude’s plugin runs on the app’s own program and data folder, with neither on the Mac', async (t) => {
  const { root, hook, queue } = await setup(t)
  const folder = installedFolder(root, claudePlugin())
  await queue.offer(task('one'))
  // No runtime can be found here, and the shell names another folder.
  const { code, output } = await hook('SessionStart', { source: 'startup' }, folder, {
    PATH: '/usr/bin:/bin',
    JOB_APPLIER_ROOT: '/nowhere',
  }).done
  assert.deepEqual([code, output.slice(0, 27)], [2, 'Job Applier: 1 task is wait'])
})

void test('both plugins tell the main thread the same steps and safety rules', () => {
  const skill = read('skills/run-app/SKILL.md')
  const shipped = readFileSync(join(chatGptPlugin, 'skills/run-app/SKILL.md'), 'utf8')
  for (const [file, text] of generated())
    assert.equal(readFileSync(file, 'utf8'), text, 'Run bun integrations/main-thread.ts')
  for (const file of [
    join(plugin, '.claude-plugin/plugin.json'),
    join(chatGptPlugin, 'plugin.json'),
  ])
    assert.equal(JSON.parse(readFileSync(file, 'utf8')).version, pluginVersion)
  for (const rule of skill.split('\n').filter((line) => /^(-|\d\.) /.test(line)))
    assert.ok(shipped.includes(rule), rule)
  assert.match(shipped, /^- `pages` in the answer of `read_main_thread` .*`openPage`.*Never use/m)
  assert.throws(() => sharedRules(skill.replace('1. Call', 'Call')), /lost its steps/)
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
  const { root, hook, queue, waits } = await setup(t)
  await queue.offer(task('one'))
  const ignored = [{ session_id: 'another' }, { agent_id: 'worker' }]
  assert.deepEqual(
    await Promise.all(ignored.map((input) => hook('Stop', input).done)),
    Array(2).fill({ code: 0, output: '' }),
  )
  assert.equal(waits(), 1, 'only the app knows which thread is the main one')
  assert.ok(!existsSync(join(root, 'local/assistant')), 'and nothing is left behind')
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
    assert.ok(await queue.threadSeen())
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
    const { root, hook, queue, stop, start, waits, pauses } = await setup(t)
    await stop()
    // A thread that never waited does not start to while the app is closed.
    assert.equal((await hook().done).code, 0)
    mkdirSync(join(root, 'local/assistant'), { recursive: true })
    writeFileSync(join(root, 'local/assistant/waiter-' + thread), 'an earlier turn')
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

void test('an idle thread’s waiter goes on across an update of the app', async (t) => {
  const { root, app, publish } = await publishingApp(t)
  app.wants = '8.0.0'
  publish('8.0.0')
  mkdirSync(join(root, 'local/assistant'), { recursive: true })
  writeFileSync(join(root, 'local/assistant/waiter-' + thread), 'an earlier turn')
  const child = spawn('sh', ['-c', hookOf('Stop').command], {
    env: {
      ...{ HOME: root, PATH: process.env.PATH, CLAUDE_PLUGIN_ROOT: plugin, JOB_APPLIER_ROOT: root },
      ...quickPauses(root).env,
    },
  })
  t.after(() => child.kill())
  // The first question is still open when the app is replaced.
  app.during = () => {
    app.wants = '8.0.1'
    publish('8.0.1')
  }
  child.stdin.end(JSON.stringify({ hook_event_name: 'Stop', session_id: thread }))
  await new Promise((done) => child.on('close', done))
  assert.deepEqual(app.asked, ['8.0.0', '8.0.1'])
})

void test(
  'out of time, the main thread’s waiter asks for one more turn, while the app is open',
  { timeout: 30_000 },
  async (t) => {
    const { root, hook } = await setup(t)
    const copy = join(root, 'plugin')
    cpSync(plugin, copy, { recursive: true })
    const file = join(copy, 'hooks/hooks.json')
    const timeout = hookOf('Stop').timeout
    writeFileSync(file, readFileSync(file, 'utf8').replaceAll(String(timeout), '60.2'))
    // With the app closed nobody can say that this is still the main thread.
    const closed = join(root, 'closed')
    mkdirSync(join(closed, 'local/assistant'), { recursive: true })
    writeFileSync(join(closed, 'local/assistant/waiter-' + thread), 'an earlier turn')
    const nobody = JSON.stringify({ url: 'http://127.0.0.1:9/api', token: 'synthetic' })
    writeFileSync(join(closed, 'local/assistant-access.json'), nobody)
    const started = Date.now()
    const waiters = [root, closed].map(
      (folder) => hook('Stop', {}, copy, { JOB_APPLIER_ROOT: folder }).done,
    )
    const [listened, alone] = await Promise.all(waiters)
    assert.ok(Date.now() - started >= 200)
    assert.deepEqual(alone, { code: 0, output: '' })
    // That turn's end starts the next waiter, so the thread goes on listening.
    assert.deepEqual(listened, {
      code: 2,
      output:
        'Job Applier: still listening. Nothing waits. End this turn without a reply. This is not an error.\n',
    })
  },
)

void test('neither plugin says anything about any kind of work', () => {
  const work =
    /e-?mail|inbox|r[eé]sum[eé]|\bcv\b|cover letter|\bmatch(?!es `answerSchema`)|interview|recruit|outreach|posting|compan(y|ies)|(?<!list_|connector\.)calendar/i
  for (const file of [...pluginFiles(), ...pluginFiles(chatGptPlugin)])
    assert.doesNotMatch(readFileSync(file, 'utf8'), work, file)
})

void test('nothing in either plugin starts the command line or names a fixed port', () => {
  for (const file of [...pluginFiles(), ...pluginFiles(chatGptPlugin)]) {
    const text = readFileSync(file, 'utf8')
    assert.doesNotMatch(text, /claude -p|\bclaude\s+(auth|login|mcp|plugin)\b|7104/, file)
  }
})

const ours = 'mcp__plugin_job-applier_tasks__'
const chrome = 'mcp__claude-in-chrome__'
const gmail = 'mcp__f0930f65-78d5-4f9e-9d65-000000000000__'

/** Runs the shipped guard as the desktop app does before a tool call. */
async function guard(input: unknown, root: string, folder = plugin, path = process.env.PATH) {
  // Without a matcher the hook runs before every tool.
  const [{ matcher, hooks }] = json('hooks/hooks.json').hooks.PreToolUse
  assert.equal(matcher, undefined)
  // Not in this process's way: its server answers the guard.
  const child = spawn('/bin/sh', ['-c', hooks[0].command], {
    env: { HOME: root, PATH: path, CLAUDE_PLUGIN_ROOT: folder, JOB_APPLIER_ROOT: root },
    stdio: ['pipe', 'pipe', 'ignore'],
  })
  let stdout = ''
  child.stdout.on('data', (chunk) => (stdout += chunk))
  child.stdin.end(typeof input === 'string' ? input : JSON.stringify(input))
  const status = await new Promise((done) => child.on('close', done))
  if (status !== 0) return status === 2 ? 'blocked' : 'failed ' + status
  if (!stdout) return 'open'
  const { hookEventName, permissionDecision } = JSON.parse(stdout).hookSpecificOutput
  assert.equal(hookEventName, 'PreToolUse')
  return permissionDecision as string
}

/** What the guard decides about each call. One process loads the shipped program afresh for every
 * call, as the hook would, because starting a process for each takes most of this file's time. A
 * call is over when nothing is left to do, which is when the program itself would end. */
async function decisions(calls: object[], root: string) {
  const program = `
    const fs = require('node:fs')
    const { guard, calls } = JSON.parse(fs.readFileSync(0, 'utf8'))
    const real = fs.readFileSync
    const print = console.log
    const all = []
    let input
    fs.readFileSync = (file, ...rest) => (file === 0 ? input : real(file, ...rest))
    require('node:module').syncBuiltinESMExports()
    console.log = (text) =>
      (all[all.length - 1] = JSON.parse(text).hookSpecificOutput.permissionDecision)
    const next = () => {
      const at = all.length
      if (at === calls.length) {
        print(JSON.stringify(all))
        process.exit()
      }
      input = JSON.stringify(calls[at])
      all.push('open')
      void import(guard + '?' + at)
    }
    process.on('beforeExit', next)
    next()`
  const child = spawn(process.execPath, ['--no-env-file', '-e', program], {
    env: { HOME: root, PATH: process.env.PATH, JOB_APPLIER_ROOT: root },
  })
  let [said, wrong] = ['', '']
  child.stdout.on('data', (chunk) => (said += chunk))
  child.stderr.on('data', (chunk) => (wrong += chunk))
  const given = calls.map((call) => ({ session_id: thread, ...call }))
  child.stdin.end(JSON.stringify({ guard: join(plugin, 'scripts/guard.mjs'), calls: given }))
  assert.equal(await new Promise((done) => child.on('close', done)), 0, wrong)
  return JSON.parse(said) as string[]
}

void test('the guard holds each of the plugin’s agents to its few tools', async (t) => {
  const { root } = await setup(t)
  const call = (agent: string, tool: string) => ({
    agent_type: 'job-applier:' + agent,
    tool_name: tool,
    tool_input: {},
  })
  const open = {
    worker: [ours + 'claim_task', ours + 'submit_result', ours + 'release_task'],
    'browser-worker': [
      ours + 'task_step',
      chrome + 'computer',
      chrome + 'file_upload',
      'ToolSearch',
    ],
    'mail-reader': [
      ours + 'claim_task',
      gmail + 'search_threads',
      gmail + 'get_thread',
      gmail + 'get_message',
      'ToolSearch',
    ],
    scheduler: [
      ours + 'claim_task',
      gmail + 'get_thread',
      gmail + 'list_events',
      gmail + 'suggest_time',
    ],
    'mail-sender': [ours + 'submit_result', gmail + 'get_thread', gmail + 'reply', 'ToolSearch'],
  }
  const shut = {
    worker: [
      'Bash',
      'ToolSearch',
      ours + 'bind_main_thread',
      ours + 'call_app_tool',
      ours + 'task_step',
      chrome + 'navigate',
    ],
    'browser-worker': [
      'Bash',
      'Read',
      'WebFetch',
      gmail + 'get_message',
      chrome + 'browser_batch',
      chrome + 'autofill_credential',
      ours + 'list_tasks',
      ours + 'release_main_thread',
      ours + 'call_app_tool',
    ],
    'mail-reader': [
      'Bash',
      'Write',
      'Agent',
      ...['send_message', 'create_draft', 'trash_thread', 'label_message', 'forward'].map(
        (name) => gmail + name,
      ),
      gmail + 'download_gmail_attachment',
      gmail + 'get_message_and_send',
      ours + 'task_step',
      ours + 'list_app_tools',
      chrome + 'navigate',
      'mcp__plugin_other_server__get_message',
    ],
    scheduler: [
      'Bash',
      ...['reply', 'create_event', 'update_event', 'delete_event', 'respond_to_event'].map(
        (name) => gmail + name,
      ),
    ],
    'mail-sender': [
      'Bash',
      ...[
        'send_message',
        'forward',
        'create_draft',
        'search_threads',
        'trash_thread',
        'reply_all',
      ].map((name) => gmail + name),
      chrome + 'navigate',
    ],
    'some-later-agent': [ours + 'claim_task'],
  }
  const pairs = (each: Record<string, string[]>) =>
    Object.entries(each).flatMap(([agent, tools]) => tools.map((tool) => [agent, tool] as const))
  const all = [...pairs(open), ...pairs(shut)]
  const decided = await decisions(
    all.map(([agent, tool]) => call(agent, tool)),
    root,
  )
  assert.deepEqual(
    all.map(([agent, tool], at) => `${agent} ${tool} ${decided[at]}`),
    [
      ...pairs(open).map(([agent, tool]) => `${agent} ${tool} open`),
      ...pairs(shut).map(([agent, tool]) => `${agent} ${tool} deny`),
    ],
  )
  // And through the hook itself, once each way.
  assert.equal(await guard(call('worker', 'Bash'), root), 'deny')
})

void test('the plugin’s hook spares a question only for a harmless call, once the person said so', async (t) => {
  const { root, hook, queue, access } = await setup(t)
  const { url, token } = access
  const says = async (tool_name: string, tool_input: object = {}, more: object = {}) => {
    const given = { tool_name, tool_input, ...more }
    const { code, output } = await hook('PreToolUse', given).done
    assert.equal(code, 0, output)
    return output ? JSON.parse(output).hookSpecificOutput.permissionDecision : 'silent'
  }
  const call = (tool_name: string, tool_input: object = {}, more: object = {}) => ({
    ...{ tool_name, tool_input, ...more },
  })
  const app = (name: string, input: object = {}) => call(ours + 'call_app_tool', { name, input })
  const read = () => says(ours + 'call_app_tool', { name: 'readActionItems', input: {} })
  assert.equal(await queue.hookWorks(), false)
  assert.equal(await read(), 'silent', 'nothing without the person’s yes')
  assert.equal(await queue.hookWorks(), true)
  setUnasked(true)
  assert.deepEqual(
    await decisions([app('readActionItems')], root),
    ['open'],
    'nor for an assistant not in use',
  )
  const before = process.env.JOB_APPLIER_CLAUDE_APP
  process.env.JOB_APPLIER_CLAUDE_APP = root
  t.after(() => {
    if (before === undefined) delete process.env.JOB_APPLIER_CLAUDE_APP
    else process.env.JOB_APPLIER_CLAUDE_APP = before
  })
  chooseAssistant('claude')
  // One browser seat, so one task at a time.
  const have = async (kind: string) => {
    await queue.offer({ ...task(kind), kind })
    assert.ok(await queue.claim(kind, thread))
  }
  await have('browser.read')
  // Through the hook itself, once, and the others as the same program decides them.
  assert.equal(await read(), 'allow')
  const harmless = [
    app('manageOutreach', { action: 'read' }),
    call(ours + 'list_app_tools'),
    call(ours + 'claim_task', { taskId: 'x' }, { agent_type: 'job-applier:worker' }),
    call(ours + 'task_step', { taskId: 'browser.read' }),
  ]
  assert.deepEqual(await decisions(harmless, root), Array(4).fill('allow'))
  await queue.clear('browser.read')
  await have('browser.act')
  const goesOut = [
    app('manageOutreach', { action: 'approve' }),
    app('decideInterviewReply', { approve: true }),
    app('decideInterviewReply'),
    app('decideApplicationReview', { approve: true }),
    app('changeJobTracker', { request: 'fill' }),
    app('changeJobTracker', { confirmSubmission: true }),
    app('deletePeerStudy'),
    app('someLaterTool'),
    app('constructor'),
  ]
  const leftToClaude = [
    call(ours + 'some_later_tool'),
    call(ours + 'task_step', { taskId: 'browser.act' }),
    call(ours + 'task_step', { taskId: 'unknown' }),
    call('Bash', { command: ours + 'call_app_tool' }),
    call('mcp__other__call_app_tool', { name: 'readActionItems' }),
  ]
  // A worker's refusals win.
  const worker = call(ours + 'call_app_tool', {}, { agent_type: 'job-applier:worker' })
  assert.deepEqual(await decisions([...goesOut, ...leftToClaude, worker], root), [
    ...goesOut.map(() => 'ask'),
    ...leftToClaude.map(() => 'open'),
    'deny',
  ])
  const old = { Origin: new URL(url).origin, 'Content-Type': 'application/json' }
  const ask = (headers: object) =>
    fetch(url + '/assistant/tools/question', {
      method: 'POST',
      headers: { ...old, ...headers },
      body: JSON.stringify({ tool: ours + 'list_app_tools' }),
    })
  assert.equal((await ask({})).status, 401)
  const later = { Authorization: 'Bearer ' + token, 'X-Job-Applier-Plugin': '0.0.1' }
  assert.deepEqual(
    await (await ask(later)).json(),
    { decision: 'allow' },
    'an older plugin may ask',
  )
  // An app that cannot be asked leaves the question to Claude.
  writeFileSync(accessFile(), JSON.stringify({ url: 'http://127.0.0.1:9', token }))
  assert.equal(await read(), 'silent')
})

void test('while the app’s own browser is in use, a worker cannot touch the person’s', async (t) => {
  const { root, db } = await setup(t)
  const use = (...tools: string[]) =>
    decisions(
      tools.map((tool_name) => ({
        ...{ agent_type: 'job-applier:browser-worker', tool_name, tool_input: {} },
      })),
      root,
    )
  // The app says so in a file. A task that went to the person's browser opens it, until it ends.
  await db.insertInto('jobApplierBackgroundBrowser').values({ id: 1, inUse: 1 }).execute()
  await shareTaskBrowser(db)
  assert.deepEqual(await use(chrome + 'computer', ours + 'task_step'), ['deny', 'open'])
  const queue = taskQueue(db)
  const browser = { use: 'person' as const, again: null, moves: 1 }
  const task = { taskId: 'moved', provider: 'claude', kind: 'browser.read', deadlineMs: 60_000 }
  await queue.offer({ ...task, prompt: 'synthetic', schema: {}, browser })
  const { claimToken } = (await queue.claim('moved', 'worker'))!
  await shareTaskBrowser(db)
  assert.deepEqual(await use(chrome + 'computer'), ['open'])
  await queue.submit('moved', claimToken, '{}')
  await shareTaskBrowser(db)
  assert.deepEqual(await use(chrome + 'computer'), ['deny'])
})

void test('the guard blocks our agents when it cannot decide, and nobody else ever', async (t) => {
  const { root } = await setup(t)
  const ourCall = { agent_type: 'job-applier:mail-reader', tool_name: gmail + 'get_message' }
  const others = [
    { tool_name: 'Bash', tool_input: { command: 'synthetic' } },
    { agent_type: 'mail-reader', tool_name: 'Bash' },
    { agent_type: 'other:worker', tool_name: 'Bash' },
    // The main thread starts one of our agents, or only talks about it.
    { tool_name: 'Agent', tool_input: { subagent_type: 'job-applier:mail-reader' } },
    { tool_name: 'Write', tool_input: { content: JSON.stringify(ourCall) } },
    { agent_type: 'other', tool_name: 'X', tool_input: { agent_type: 'job-applier:worker' } },
  ]
  // Each of these is a process of its own, so they run side by side.
  const all = (inputs: unknown[], folder = plugin) =>
    Promise.all(inputs.map((input) => guard(input, root, folder)))
  assert.deepEqual(await all(others), Array(others.length).fill('open'))
  const text = JSON.stringify(ourCall)
  const cut = [{ agent_type: 'job-applier:mail-reader' }, text.slice(0, -1)]
  assert.deepEqual(await all([...cut, JSON.stringify(ourCall, null, 2)]), [
    ...['blocked', 'blocked'],
    'open',
  ])
  const broken = join(root, 'broken')
  cpSync(plugin, broken, { recursive: true })
  writeFileSync(join(broken, 'scripts/guard.mjs'), 'this is not a program')
  assert.deepEqual(await all([ourCall, others[0]], broken), ['blocked', 'open'])
  // No Bun and no Node.js on this Mac.
  writeFileSync(join(broken, 'scripts/run.sh'), 'exit 1')
  assert.deepEqual(await all([ourCall, others[0]], broken), ['blocked', 'open'])
})

void test('the MCP server offers five task tools and six for the main thread, and a mail task only to the agent that the guard has just seen', async (t) => {
  const { root, queue } = await setup(t)
  const client = mcpClient(root)
  t.after(client.close)
  await client.ready
  const { result } = await client.request('tools/list')
  const tools = result?.tools as {
    name: string
    _meta?: Record<string, unknown>
  }[]
  assert.deepEqual(
    tools.map((tool) => tool.name),
    [
      'list_tasks',
      'claim_task',
      'task_step',
      'submit_result',
      'release_task',
      'read_main_thread',
      'bind_main_thread',
      'release_main_thread',
      'use_app',
      'list_app_tools',
      'call_app_tool',
    ],
  )
  assert.equal(tools[1]._meta?.['anthropic/maxResultSizeChars'], 500_000)
  assert.equal(json('.mcp.json').mcpServers.tasks.alwaysLoad, true)
  assert.ok((await client.request('unknown/method')).error)
  assert.ok((await client.tool('read_file')).isError)

  await queue.offer({ ...task('mail'), kind: 'connector.gmail.read' })
  const claim = async (agent?: string) => {
    if (agent)
      await guard(
        {
          agent_type: 'job-applier:' + agent,
          tool_name: ours + 'claim_task',
          tool_input: { taskId: 'mail' },
        },
        root,
      )
    return !(await client.tool('claim_task', { taskId: 'mail' })).isError
  }
  assert.equal(await claim(), false, 'the guard did not run')
  assert.equal(await claim('worker'), false)
  assert.equal(await claim('browser-worker'), false)
  assert.equal(await claim(), false, 'an earlier sighting does not count')
  assert.equal(await claim('mail-reader'), true)
})

void test('a step whose answer is lost is not asked again', { timeout: 30_000 }, async (t) => {
  const { root, access } = await setup(t)
  let asked = 0
  const server = createServer((req) => {
    asked += 1
    req.socket.destroy()
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())
  const { port } = server.address() as AddressInfo
  writeFileSync(
    join(root, 'local/assistant-access.json'),
    JSON.stringify({ ...access, url: `http://127.0.0.1:${port}/api` }),
  )
  const client = mcpClient(root)
  t.after(client.close)
  await client.ready
  const given = { taskId: 'one', claimToken: 'token', name: 'synthetic', input: {} }
  const reply = await client.tool('task_step', given)
  assert.ok(reply.isError)
  assert.match(reply.text, /lost/)
  assert.equal(asked, 1)
})

await test('the Claude app’s own program is found in either folder layout, newest first', () => {
  const folders: Record<string, string[]> = {
    '/s/claude-code': ['2.1.9', '2.1.358', 'predownload-version'],
    '/s/claude-code/2.1.358': ['2e91923ba1d1'],
    '/s/claude-code/2.1.9': ['claude.app'],
  }
  const list = (path: string) => {
    if (path.endsWith('predownload-version')) throw new Error('ENOTDIR')
    return folders[path] ?? []
  }
  const end = 'claude.app/Contents/MacOS/claude'
  const found = downloadedPrograms('/s', list)
  const newer = found.indexOf(`/s/claude-code/2.1.358/2e91923ba1d1/${end}`)
  const older = found.indexOf(`/s/claude-code/2.1.9/${end}`)
  assert.ok(newer >= 0 && older > newer, found.join(' '))
})
