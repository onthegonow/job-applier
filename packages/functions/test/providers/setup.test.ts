import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { saveMail } from '../../src/mail/mail-store.js'
import { saveSettings } from '../../src/refresh/settings.js'
import { mailbox, mailItem } from '../lib/fixtures/areas/mail.js'
import { claudeHasPlugin } from '../lib/fixtures/assistant-server.js'
import { runsUnasked } from '../../src/providers/settings.js'
import { taskQueue } from '../../src/providers/task-queue.js'
import { answerAsWorker, app, mac } from './setup-machine.test.js'

const of = <T extends { id: string }>(assistants: T[], id: string) =>
  assistants.find((each) => each.id === id)!

void test('neither installed: says what to install and starts nothing', async (t) => {
  const { started, settings } = mac(t, {})
  const { setup } = await app(t, { plugin: false })
  const view = await setup({ check: 'all' })
  assert.deepEqual([view.next, view.about, view.chosen], ['install', null, null])
  assert.ok(
    view.assistants.every(({ problem, download }) => problem && download.startsWith('https:')),
  )
  assert.deepEqual(started(), [])
  assert.equal(settings(), null)
})

void test('only ChatGPT: it is checked, then picked, then the thread question', async (t) => {
  const { started, settings, prompts } = mac(t, { chatGpt: true })
  const { bind, setup, settled } = await app(t, { plugin: false })
  assert.deepEqual([(await setup()).next, started()], ['check', []])
  // Two checks at once are one check.
  await Promise.all([setup({ check: 'codex' }), setup({ check: 'codex' })])
  await settled()
  const view = await setup()
  assert.deepEqual([view.next, view.chosen], ['thread', 'codex'])
  assert.equal(of(view.assistants, 'codex').state, 'ready')
  assert.equal(of(view.assistants, 'claude').problem, 'not_installed')
  assert.deepEqual(JSON.parse(settings()!), { provider: 'codex' })
  assert.equal(prompts().length, 1)
  assert.match(prompts()[0], /synthetic check/)
  assert.ok(
    started().every((line) => /codex app-server|codex archive/.test(line)),
    String(started()),
  )
  await bind('codex')
  assert.equal((await setup()).next, 'done')
  // Without a main thread, the question is not asked twice.
  assert.equal((await setup({ releaseThread: true })).next, 'thread')
  assert.equal((await setup({ withoutThread: 'codex' })).next, 'done')
  assert.deepEqual(JSON.parse(settings()!), { provider: 'codex', withoutThread: ['codex'] })
})

void test('only Claude: no other program ever starts, and it needs a thread first', async (t) => {
  const { started, settings } = mac(t, { claude: true })
  const { bind, setup, settled, queue } = await app(t, { plugin: false })
  let view = await setup()
  assert.deepEqual([view.next, of(view.assistants, 'claude').problem], ['fix', 'no_plugin'])
  await assert.rejects(setup({ check: 'codex' }), /not installed/)
  await assert.rejects(setup({ choose: 'codex' }), /not installed/)

  // A preview copy refuses the plugin, so it says that and not that the plugin is missing.
  process.env.JOB_APPLIER_PREVIEW = '1'
  t.after(() => delete process.env.JOB_APPLIER_PREVIEW)
  assert.equal(of((await setup()).assistants, 'claude').problem, 'preview')
  delete process.env.JOB_APPLIER_PREVIEW

  claudeHasPlugin()
  view = await setup()
  assert.deepEqual([view.next, view.about], ['thread', 'claude'])
  // A thread of the other assistant does not count.
  await bind('codex')
  assert.equal(of((await setup()).assistants, 'claude').problem, 'no_thread')
  await bind('claude')
  assert.equal(of((await setup()).assistants, 'claude').state, 'unchecked', 'nothing is known yet')
  await setup({ check: 'claude' })
  await settled()
  assert.equal(of((await setup()).assistants, 'claude').problem, 'not_listening')
  await queue.listening()
  assert.equal((await setup()).next, 'check')

  await setup({ check: 'claude' })
  let task
  while (!(task = (await queue.waiting())[0])) await new Promise((r) => setTimeout(r, 5))
  assert.equal((await setup()).next, 'wait')
  const claim = await queue.claim(task.taskId, 'worker')
  assert.equal(
    (await queue.submit(task.taskId, claim!.claimToken, '{"sum":42}')).result,
    'accepted',
  )
  await settled()
  while ((await setup()).next === 'wait') await new Promise((r) => setTimeout(r, 50))
  view = await setup()
  assert.deepEqual([view.next, view.chosen], ['done', 'claude'])
  assert.deepEqual(JSON.parse(settings()!), { provider: 'claude' })
  assert.deepEqual(started(), [])
})

void test('both: asks, whatever state they are in, and keeps the answer', async (t) => {
  const { started } = mac(t, { chatGpt: true, claude: true })
  const { bind, setup, settled } = await app(t, { plugin: false })
  assert.deepEqual([(await setup()).next, started()], ['choose', []])
  await setup({ check: 'all' })
  await settled()
  let view = await setup()
  assert.deepEqual([view.next, view.chosen, view.active], ['choose', null, null])
  assert.equal(of(view.assistants, 'codex').state, 'ready')
  const count = started().length
  view = await setup({ choose: 'claude' })
  assert.deepEqual([view.chosen, view.next], ['claude', 'fix'])
  assert.equal(started().length, count, 'choosing Claude starts nothing')
  await bind('codex')
  view = await setup({ choose: 'codex' })
  assert.deepEqual([view.chosen, view.next], ['codex', 'done'])
})

void test('each problem of a check or of later work is named, picks nothing and can be checked again', async (t) => {
  const computer = mac(t, { chatGpt: true })
  const { setup, settled, queue } = await app(t, { plugin: false })
  for (const { name, plan, problem, turns = 0 } of [
    { name: 'signed out', plan: { account: null }, problem: 'signed_out' },
    { name: 'a program that quits', plan: { exit: true }, problem: 'cannot_open' },
    { name: 'a wrong answer', plan: { answer: { sum: 41 } }, problem: 'wrong_answer', turns: 1 },
    { name: 'no JSON', plan: { answer: 'hello' }, problem: 'invalid_output', turns: 2 },
  ]) {
    const before = computer.prompts().length
    computer.plan(plan)
    await setup({ check: 'codex' })
    await settled()
    const view = await setup()
    assert.deepEqual([view.next, view.chosen], ['fix', null], name)
    assert.equal(of(view.assistants, 'codex').problem, problem)
    assert.equal(computer.prompts().length - before, turns, name)
  }
  computer.plan({})
  await setup({ check: 'codex' })
  await settled()
  const view = await setup()
  assert.deepEqual([view.next, view.chosen], ['thread', 'codex'])

  // Work that finds the assistant signed out says so too.
  const task = { taskId: 'later', provider: 'codex', kind: 'text', deadlineMs: 1 }
  const error = { code: 'signed_out' as const, message: 'x', effects: 'none' as const }
  await sleep(5)
  await queue.store(task, Date.now(), { error })
  const later = await setup()
  assert.deepEqual([later.next, of(later.assistants, 'codex').problem], ['fix', 'signed_out'])

  // Out of quota also says when it resets.
  const resetsAt = Math.floor(Date.now() / 1000) + 3600
  computer.plan({ error: { message: 'x', codexErrorInfo: 'usageLimitExceeded' }, resetsAt })
  await setup({ check: 'codex' })
  await settled()
  const { state, problem, resumeAt } = of((await setup()).assistants, 'codex')
  assert.deepEqual([state, problem, resumeAt], ['problem', 'quota', resetsAt * 1000])
})

void test('an app removed after setup is named, and the other is not used', async (t) => {
  const { install, started } = mac(t, { chatGpt: true, claude: true })
  const { setup } = await app(t, { plugin: false })
  await setup({ choose: 'claude' })
  install({ claude: false })
  const view = await setup()
  assert.deepEqual([view.next, view.about, view.chosen], ['install', 'claude', 'claude'])
  await setup({ check: 'all' }).catch(() => {})
  assert.equal((await setup()).chosen, 'claude')
  assert.ok(started().length < 3)
})

void test('setup names what the last browser and mail tasks lacked, and starts nothing', async (t) => {
  const { started } = mac(t, { claude: true })
  const { setup, queue } = await app(t, { plugin: false })
  const missing = async () => of((await setup()).assistants, 'claude').missing
  assert.deepEqual(await missing(), { browser: false, mail: false })
  const task = { provider: 'claude', prompt: 'x', schema: {}, deadlineMs: 60_000 }
  await queue.offer({ ...task, taskId: 'page', kind: 'browser.act', once: true })
  await answerAsWorker(queue, { blocked: 'browser' })
  assert.deepEqual(await missing(), { browser: true, mail: false })
  assert.deepEqual(started(), [])
})

const own = '# mine\nmodel = "synthetic"\n\n[mcp_servers.notes]\ncommand = "notes" # keep\n'
/** The same steps for both. Only the settings, and what changes them, are each app's own. */
for (const { id, before, fresh, bad } of [
  {
    id: 'codex' as const,
    before: own,
    fresh: ['marketplace/add', 'plugin/install'],
    bad: 'not = = toml',
  },
  {
    id: 'claude' as const,
    before: JSON.stringify({ model: 'synthetic', enabledPlugins: { 'job-applier@mine': true } }),
    fresh: [
      'uninstall job-applier@mine',
      'marketplace add STAGED',
      'install job-applier@job-applier',
    ],
    bad: '{',
  },
])
  void test(`${id}: the plugin is installed only when asked, once, again after an update, and removed`, async (t) => {
    const { root, config, claudeConfig, installs, started } = mac(t, {
      chatGpt: true,
      claude: true,
    })
    const { setup, bind, queue } = await app(t, { plugin: false })
    const file = id === 'codex' ? config : claudeConfig
    mkdirSync(join(file, '..'), { recursive: true })
    const tools = async (input = {}) => of((await setup(input)).assistants, id).tools
    const read = () => readFileSync(file, 'utf8')
    assert.equal(await tools(), 'not_connected')
    writeFileSync(file, before)
    // Another copy by the same name would do everything twice.
    assert.equal(await tools(), id === 'claude' ? 'other_copy' : 'not_connected')
    assert.deepEqual([read(), started(), installs()], [before, [], []], 'reading changes nothing')

    process.env.JOB_APPLIER_PREVIEW = '1'
    t.after(() => delete process.env.JOB_APPLIER_PREVIEW)
    await assert.rejects(setup({ connect: id }), /preview/i)
    await assert.rejects(setup({ disconnect: id }), /preview/i)
    delete process.env.JOB_APPLIER_PREVIEW
    assert.deepEqual([started(), installs()], [[], []])

    const staged = join(root, 'local/assistant-plugin', id)
    for (let i = 0; i < 2; i++) assert.equal(await tools({ connect: id }), 'connected')
    const steps = fresh.map((step) => step.replace('STAGED', staged))
    assert.deepEqual(installs(), steps, 'the second time did nothing')
    const connected = read()
    assert.match(connected, /synthetic/)

    // An older version that stays beside the one in use says nothing about it.
    if (id === 'codex') mkdirSync(join(config, '../plugins/cache/job-applier/job-applier/0.0.1'))
    else writeFileSync(file, connected.replace('": true', '": true, "job-applier@old": false'))
    assert.equal(await tools(), 'connected')
    writeFileSync(file, connected)

    // A newer app carries a newer plugin. The installed one stays until the person says so.
    const copies = join(config, '../plugins/cache/job-applier/job-applier')
    const manifest =
      id === 'codex'
        ? join(copies, readdirSync(copies).sort().at(-1)!, 'plugin.json')
        : join(staged, 'job-applier/.claude-plugin/plugin.json')
    const newer = readFileSync(manifest, 'utf8')
    writeFileSync(manifest, newer.replace(/"version": ".*"/, '"version": "0.0.9"'))
    assert.equal(await tools(), 'out_of_date')
    assert.equal(await tools({ connect: id }), 'connected')
    writeFileSync(file, connected.replace(/(enabled = |@job-applier": )true/, '$1false'))
    assert.equal(await tools(), 'turned_off')
    assert.equal(await tools({ connect: id }), 'connected')
    writeFileSync(file, connected.replace(staged, '/another/copy'))
    assert.equal(await tools(), 'other_copy')
    // The plugin finds each copy of the app itself, so the main thread can use this one with it.
    await bind(id)
    await queue.called(id)
    assert.equal(await tools(), 'shared')
    // Its thread runs an old copy that this app did not install, whatever the settings name.
    const uploaded = async (input = {}) => {
      const { tools, uploaded } = of((await setup(input)).assistants, id)
      return [tools, uploaded]
    }
    await queue.calledFromCopy(id)
    assert.deepEqual(await uploaded(), ['out_of_date', true])
    assert.deepEqual(await uploaded({ connect: id }), ['out_of_date', true], 'the person’s to do')
    await sleep(2)
    await queue.called(id)
    assert.deepEqual(await uploaded(), ['connected', false])

    for (let i = 0; i < 2; i++) assert.equal(await tools({ disconnect: id }), 'not_connected')
    if (id === 'codex') assert.equal(read(), before)
    writeFileSync(file, bad)
    assert.equal(await tools(), 'unknown')
    await assert.rejects(setup({ connect: id }), /did not accept/)
    assert.equal(read(), bad, 'what cannot be read is not written over')
  })

void test('the old plugin of the main thread is told while the other assistant is in use', async (t) => {
  const { root } = mac(t, { chatGpt: true, claude: true })
  const { setup, bind, queue } = await app(t, { plugin: false })
  await setup({ connect: 'claude' })
  await setup({ choose: 'codex' })
  await bind('claude')
  await queue.called('claude')
  const claude = async (input = {}) => {
    const { chosen, mainThread, assistants } = await setup(input)
    assert.deepEqual([chosen, mainThread?.assistant], ['codex', 'claude'])
    return of(assistants, 'claude').tools
  }
  assert.equal(await claude(), 'connected')
  const manifest = 'local/assistant-plugin/claude/job-applier/.claude-plugin/plugin.json'
  const file = join(root, manifest)
  writeFileSync(file, readFileSync(file, 'utf8').replace(/"version": ".*"/, '"version": "0.0.9"'))
  assert.equal(await claude(), 'out_of_date')
  assert.equal(await claude({ connect: 'claude' }), 'connected')
})

void test('only Claude can go ahead without asking, only on a yes, and it is taken back', async (t) => {
  const { claudeConfig, settings } = mac(t, { chatGpt: true, claude: true })
  const { setup } = await app(t)
  const before = readFileSync(claudeConfig, 'utf8')
  const off = async (input = {}) => {
    const { assistants } = await setup(input)
    assert.equal(of(assistants, 'codex').questions, null)
    return of(assistants, 'claude').questions?.off
  }
  assert.equal(await off({ choose: 'claude' }), null)
  assert.equal(runsUnasked(), false)
  for (const unasked of [false, true, true]) {
    assert.equal(await off({ unasked }), unasked)
    assert.equal(runsUnasked(), unasked)
  }
  assert.equal(await off({ choose: 'codex' }), true)
  assert.equal(runsUnasked(), false, 'not while its step is out of sight')
  await setup({ choose: 'claude' })
  process.env.JOB_APPLIER_PREVIEW = '1'
  t.after(() => delete process.env.JOB_APPLIER_PREVIEW)
  await assert.rejects(setup({ unasked: false }), /preview/i)
  delete process.env.JOB_APPLIER_PREVIEW
  assert.equal(await off({ unasked: false }), false)
  assert.match(settings()!, /"unasked": false/)
  assert.equal(readFileSync(claudeConfig, 'utf8'), before, 'Claude’s own settings stay as they are')
})

void test('without the program that installs plugins, setup says what to open', async (t) => {
  const { root } = mac(t, { claude: true })
  const { setup } = await app(t, { plugin: false })
  rmSync(join(root, 'claude'))
  await assert.rejects(setup({ connect: 'claude' }), /choose Code once/)
  assert.equal((await setup()).next, 'fix')
})

for (const id of ['claude', 'codex'] as const)
  void test(`${id}: a main thread that used the app is ready, and its silence is told only when it is one`, async (t) => {
    mac(t, { chatGpt: true, claude: true }).plan({ hang: true })
    const { setup, bind, db, queue } = await app(t)
    const state = async (input = {}) => {
      const { state, problem } = of((await setup(input)).assistants, id)
      return problem ?? state
    }
    const at = (ms: number) => taskQueue(db, () => Date.now() - ms)
    const minute = 60_000
    await at(minute).called(id)
    await bind(id, { boundMs: Date.now() })
    assert.equal(await state(), 'unchecked', 'an earlier thread made that call')
    await bind(id, { boundMs: Date.now() - 600 * minute })
    // In one long turn nothing listens, and a check waits for that turn to end.
    await at(10 * minute).called(id)
    assert.equal(await state(), 'ready')
    assert.equal(await state({ check: id }), 'ready')
    await at(60 * minute).called(id)
    assert.equal(await state(), 'checking')
    if (id === 'codex') return
    // Nobody answered that check. A waiter that listens does not change that, and a call does.
    await queue.listening()
    let asked
    while (!(asked = (await queue.waiting())[0])) await sleep(5)
    await queue.clear(asked.taskId)
    while ((await state()) !== 'timeout') await sleep(10)
    await queue.called(id)
    assert.equal(await state(), 'ready')
    // Its waiter came after its last call and is gone.
    await at(10 * minute).called(id)
    await at(5 * minute).listening()
    assert.equal(await state(), 'not_listening')
  })

void test('settings show the main thread, how its check goes, and release it', async (t) => {
  mac(t, { chatGpt: true, claude: true })
  const { setup, queue, bind, db } = await app(t)
  assert.equal((await setup()).mainThread, null)
  const long = Date.now() - 60 * 60_000
  const states = []
  for (const more of [
    {},
    { boundMs: long },
    { boundMs: long, polledMs: long },
    { polledMs: Date.now() },
    { automation: null },
  ]) {
    await bind('codex', more)
    states.push((await setup()).mainThread?.state)
  }
  assert.deepEqual(states, ['waiting', 'stale', 'stale', 'checking', 'no_heartbeat'])

  // Hours of silence from another Claude thread say nothing about the one chosen since.
  await queue.listening()
  await bind('claude', { boundMs: Date.now() + 1000 })
  const { mainThread, assistants } = await setup()
  assert.deepEqual([mainThread?.assistant, mainThread?.state], ['claude', 'waiting'])
  assert.deepEqual(
    [of(assistants, 'claude').thread, of(assistants, 'codex').thread],
    ['chosen', 'open'],
  )

  const released = await setup({ releaseThread: true })
  assert.equal(released.mainThread, null)
  assert.equal(of(released.assistants, 'claude').thread, 'open')
  const { cursor } = await db
    .selectFrom('jobApplierMainThread')
    .select('cursor')
    .executeTakeFirstOrThrow()
  assert.equal(cursor, 'synthetic', 'the next thread goes on where this one stopped')
})

void test('what needs the person wakes the main thread once, in the words of the notification', async (t) => {
  const { queued, started, plan } = mac(t, { chatGpt: true, claude: true })
  const { run, settled, over, bind, db, setup } = await app(t)
  type Read = { news: { earlier?: number; items: { ask: string }[] } | null }
  const thread = randomUUID()
  const long = Date.now() - 60 * 60_000
  saveSettings({ mailbox })
  const offer = (id: string) =>
    saveMail(db, mailbox, [mailItem(id, { state: 'review', kind: 'offer', jobId: null })])
  const look = () => run('wakeWaitingThread', undefined)
  const wakes = () => db.selectFrom('workflowRuns').select('workflowRunId').execute()
  const read = async () => ((await run('readThreadNews', {})) as Read).news
  // One was notified today. The other two have been open for longer.
  await offer('one')
  const { items } = (await run('readActionItems', {})) as { items: { key: string; kind: string }[] }
  const offered = items.filter(({ kind }) => kind === 'offer').map(({ key }) => key)
  // The Mac window gets the words from here too, once.
  const claim = () =>
    run('claimNotifications', { keys: offered, shown: true }) as Promise<{
      keys: string[]
      text: string | null
    }>
  const notified = await claim()
  assert.match(notified.text!, /offer.*\?$/)
  assert.deepEqual(await claim(), { keys: [], text: null })
  for (const id of ['old', 'older']) await offer(id)
  await bind('codex', { thread })
  await look()
  assert.equal((await wakes()).length, 0, 'its first check has not read the feed yet')
  await bind('codex', { thread, polledMs: long })
  await look()
  while (!queued().length) await sleep(10)
  const [{ threadId, input }] = queued()
  assert.equal(threadId, thread)
  assert.match(input[0].text, /^Job Applier: .*offer.*\?\n/)
  assert.ok(input[0].text.includes(notified.text!), 'the chat hears the same words')
  assert.match(input[0].text, /\n2 other things have been waiting.*\?\n/)
  assert.match(input[0].text, /poll_updates/)
  await offer('two')
  await look()
  assert.equal((await wakes()).length, 1, 'it has not answered the first message')
  await db
    .updateTable('jobApplierMainThread')
    .set({ polledMs: Date.now() + 1000, wake: 'check' })
    .execute()
  const [{ workflowRunId }] = await wakes()
  assert.equal((await over(workflowRunId)).status, 'completed')
  assert.equal((await setup()).mainThread?.wake, 'message', 'it answered')
  const news = await read()
  assert.deepEqual([news?.items.length, !!news?.items[0].ask, news?.earlier], [2, true, 2])
  await look()
  assert.deepEqual([await read(), (await wakes()).length], [null, 1], 'each is told once')

  rmSync(join(process.env.JOB_APPLIER_ROOT!, 'queue.json'))
  plan({ noQueue: true })
  await bind('codex', { thread, polledMs: long + 1, wokenMs: long })
  await offer('three')
  for (let i = 0; i < 2; i++) await look()
  await settled()
  assert.deepEqual([queued().length, (await wakes()).length], [0, 2])
  assert.equal((await setup()).mainThread?.wake, 'check')

  // Claude's plugin asks by itself. The run only keeps what there is to say.
  await bind('claude', { thread, polledMs: null })
  const before = started().length
  await read()
  await offer('four')
  await look()
  await settled()
  const wait = (repeat = false) =>
    run('waitForAssistantTasks', { session: thread, repeat, waitMs: 0 }) as Promise<{
      waiting: number
      notice: string | null
    }>
  const list = async () =>
    ((await run('listAssistantTasks', {})) as { next?: string }).next !== undefined
  assert.equal(await list(), false)
  const first = await wait()
  assert.deepEqual([first.waiting, /offer.*\?$/.test(first.notice!)], [1, true])
  assert.equal(await list(), true, 'an older plugin learns from the list what to do')
  assert.deepEqual([(await wait()).waiting, (await wait(true)).waiting], [0, 1])
  assert.deepEqual([(await read())?.items.length, await list()], [1, false])
  assert.equal((await wait(true)).waiting, 0, 'what was read is never offered again')
  // The person settles this one before the chat hears of it.
  await offer('five')
  await look()
  await settled()
  await db
    .updateTable('jobApplierMail')
    .set({ state: 'dismissed' })
    .where('messageId', '=', 'five')
    .execute()
  assert.equal((await wait()).waiting, 0)
  assert.equal(started().length, before, 'its plugin listens for itself')
})
