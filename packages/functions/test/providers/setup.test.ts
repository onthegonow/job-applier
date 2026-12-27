import assert from 'node:assert/strict'
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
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
  const { started, settings, prompts, bind } = mac(t, { chatGpt: true })
  const { setup, settled } = await app(t, { plugin: false })
  assert.deepEqual([(await setup()).next, started()], ['check', []])
  await setup({ check: 'codex' })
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
  bind('heartbeat-1')
  assert.equal((await setup()).next, 'done')
})

void test('only Claude: no other program ever starts, and it needs a thread first', async (t) => {
  const { started, bind, settings } = mac(t, { claude: true })
  const { setup, settled, queue } = await app(t, { plugin: false })
  let view = await setup()
  assert.deepEqual([view.next, of(view.assistants, 'claude').problem], ['fix', 'no_plugin'])
  await assert.rejects(setup({ check: 'codex' }), /not installed/)
  await assert.rejects(setup({ choose: 'codex' }), /not installed/)

  // A preview copy refuses the plugin, so it says that and not that the plugin is missing.
  process.env.JOB_APPLIER_PREVIEW = '1'
  t.after(() => delete process.env.JOB_APPLIER_PREVIEW)
  assert.equal(of((await setup()).assistants, 'claude').problem, 'preview')
  delete process.env.JOB_APPLIER_PREVIEW

  await queue.seen('plugin')
  view = await setup()
  assert.deepEqual([view.next, view.about], ['thread', 'claude'])
  // A thread of the other assistant does not count.
  bind('heartbeat-1')
  assert.equal(of((await setup()).assistants, 'claude').problem, 'no_thread')
  bind('desktop-plugin')
  assert.equal(of((await setup()).assistants, 'claude').problem, 'not_listening')
  await queue.seen('thread')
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
  const { started, bind } = mac(t, { chatGpt: true, claude: true })
  const { setup, settled } = await app(t, { plugin: false })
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
  bind('heartbeat-1')
  view = await setup({ choose: 'codex' })
  assert.deepEqual([view.chosen, view.next], ['codex', 'done'])
})

for (const { name, plan, problem, turns = 0 } of [
  { name: 'signed out', plan: { account: null }, problem: 'signed_out' },
  { name: 'an API key', plan: { account: { type: 'apiKey' } }, problem: 'signed_out' },
  { name: 'a program that quits', plan: { exit: true }, problem: 'cannot_open' },
  { name: 'a wrong answer', plan: { answer: { sum: 41 } }, problem: 'wrong_answer', turns: 1 },
  { name: 'no JSON', plan: { answer: 'hello' }, problem: 'invalid_output', turns: 2 },
])
  void test(`${name} has its own problem, picks nothing and can be checked again`, async (t) => {
    const computer = mac(t, { chatGpt: true })
    computer.plan(plan)
    const { setup, settled } = await app(t, { plugin: false })
    await setup({ check: 'codex' })
    await settled()
    let view = await setup()
    assert.deepEqual([view.next, view.chosen], ['fix', null])
    assert.equal(of(view.assistants, 'codex').problem, problem)
    assert.equal(computer.prompts().length, turns)
    computer.plan({})
    await setup({ check: 'codex' })
    await settled()
    view = await setup()
    assert.deepEqual([view.next, view.chosen], ['thread', 'codex'])
  })

void test('out of quota shows when it resets, and stops counting after that', async (t) => {
  const { plan } = mac(t, { chatGpt: true })
  const resetsAt = Math.floor(Date.now() / 1000) + 3600
  plan({ error: { message: 'x', codexErrorInfo: 'usageLimitExceeded' }, resetsAt })
  const { setup, settled } = await app(t, { plugin: false })
  await setup({ check: 'codex' })
  await settled()
  const view = of((await setup()).assistants, 'codex')
  assert.deepEqual([view.state, view.problem, view.resumeAt], ['problem', 'quota', resetsAt * 1000])
})

void test('work that finds the assistant signed out shows in setup', async (t) => {
  mac(t, { chatGpt: true })
  const { setup, settled, queue } = await app(t, { plugin: false })
  await setup({ check: 'codex' })
  await settled()
  const task = { taskId: 'later', provider: 'codex', kind: 'text', deadlineMs: 1 }
  const error = { code: 'signed_out' as const, message: 'x', effects: 'none' as const }
  await new Promise((r) => setTimeout(r, 5))
  await queue.store(task, Date.now(), { error })
  const view = await setup()
  assert.deepEqual([view.next, of(view.assistants, 'codex').problem], ['fix', 'signed_out'])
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

void test('without a main thread, the question is not asked twice', async (t) => {
  const { settings } = mac(t, { chatGpt: true })
  const { setup, settled } = await app(t, { plugin: false })
  await setup({ check: 'codex' })
  await settled()
  const view = await setup().then(() => setup({ withoutThread: 'codex' }))
  assert.equal(view.next, 'done')
  assert.deepEqual(JSON.parse(settings()!), { provider: 'codex', withoutThread: ['codex'] })
})

void test('two checks at once are one check', async (t) => {
  const { prompts } = mac(t, { chatGpt: true })
  const { setup, settled } = await app(t, { plugin: false })
  await Promise.all([setup({ check: 'codex' }), setup({ check: 'codex' })])
  await settled()
  assert.equal(prompts().length, 1)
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

void test('the plugin is installed only when asked, once, again after an update, and removed', async (t) => {
  const { config, installs, started } = mac(t, { chatGpt: true, claude: true })
  const own = '# mine\nmodel = "synthetic"\n\n[mcp_servers.notes]\ncommand = "notes" # keep\n'
  writeFileSync(config, own)
  const { setup } = await app(t)
  const tools = async (input = {}) => of((await setup(input)).assistants, 'codex').tools
  assert.equal(await tools(), 'not_connected')
  assert.equal(of((await setup()).assistants, 'claude').tools, null, 'its own plugin brings them')
  assert.deepEqual([readFileSync(config, 'utf8'), started()], [own, []], 'reading changes nothing')

  process.env.JOB_APPLIER_PREVIEW = '1'
  t.after(() => delete process.env.JOB_APPLIER_PREVIEW)
  await assert.rejects(setup({ connect: 'codex' }), /preview/i)
  await assert.rejects(setup({ disconnect: 'codex' }), /preview/i)
  delete process.env.JOB_APPLIER_PREVIEW
  await assert.rejects(setup({ connect: 'claude' }), /plugin/)
  assert.deepEqual(started(), [])

  assert.equal(await tools({ connect: 'codex' }), 'connected')
  assert.equal(await tools({ connect: 'codex' }), 'connected')
  assert.deepEqual(installs(), ['marketplace/add', 'plugin/install'], 'the second time did nothing')
  const connected = readFileSync(config, 'utf8')
  assert.ok(connected.startsWith(own))
  assert.doesNotMatch(connected, /mcp_servers\.job-applier/, 'the plugin is the only way in')

  // A newer app carries a newer plugin. The installed one stays until the person says so.
  const copies = join(config, '../plugins/cache/job-applier/job-applier')
  const installed = join(copies, readdirSync(copies)[0], 'plugin.json')
  writeFileSync(
    installed,
    readFileSync(installed, 'utf8').replace(/"version": ".*"/, '"version": "0.0.9"'),
  )
  assert.equal(await tools(), 'needs_ok')
  assert.equal(await tools({ connect: 'codex' }), 'connected')
  // The person turned it off, or it came from another copy of Job Applier.
  writeFileSync(config, connected.replace('enabled = true', 'enabled = false'))
  assert.equal(await tools(), 'needs_ok')
  writeFileSync(
    config,
    connected
      .replace(/source = .*/, 'source = "/another/copy"')
      .replace('enabled = true', 'enabled = false'),
  )
  assert.equal(await tools({ connect: 'codex' }), 'connected')

  assert.equal(await tools({ disconnect: 'codex' }), 'not_connected')
  assert.equal(await tools({ disconnect: 'codex' }), 'not_connected')
  assert.equal(readFileSync(config, 'utf8'), own)
  writeFileSync(config, 'not = = toml')
  assert.equal(await tools(), 'needs_ok')
})

void test('settings show the main thread, how its check goes, and release it', async (t) => {
  const { bind, root } = mac(t, { chatGpt: true, claude: true })
  const { setup, queue } = await app(t)
  assert.equal((await setup()).mainThread, null)
  bind('hb')
  const file = join(root, 'local/lead/binding.json')
  const saved = JSON.parse(readFileSync(file, 'utf8'))
  const long = Date.now() - 60 * 60_000
  const states = []
  for (const more of [
    {},
    { bound: long },
    { bound: long, polled: long },
    { polled: Date.now() },
    { automation: '' },
  ]) {
    writeFileSync(file, JSON.stringify({ ...saved, ...more }))
    states.push((await setup()).mainThread?.state)
  }
  assert.deepEqual(states, ['waiting', 'stale', 'stale', 'checking', 'no_heartbeat'])

  // Hours of silence from another Claude thread say nothing about the one chosen since.
  await queue.seen('thread')
  writeFileSync(
    file,
    JSON.stringify({ ...saved, automation: 'desktop-plugin', bound: Date.now() + 1000 }),
  )
  const { mainThread, assistants } = await setup()
  assert.deepEqual([mainThread?.assistant, mainThread?.state], ['claude', 'waiting'])
  assert.deepEqual(
    [of(assistants, 'claude').thread, of(assistants, 'codex').thread],
    ['chosen', 'open'],
  )

  const released = await setup({ releaseThread: true })
  assert.equal(released.mainThread, null)
  assert.equal(of(released.assistants, 'claude').thread, 'open')
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { cursor: 'synthetic' })
})
