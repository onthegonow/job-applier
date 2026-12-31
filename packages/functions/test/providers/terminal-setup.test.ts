import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setUpFromTerminal, postSetup } from '../../src/providers/terminal-setup.js'
import { claudeHasPlugin } from '../lib/fixtures/assistant-server.js'
import { app, mac } from './setup-machine.test.js'

const thread = '00000000-0000-4000-8000-0000000000bb'

async function terminal(t: Parameters<typeof mac>[0], installed: Parameters<typeof mac>[1]) {
  const computer = mac(t, installed)
  const running = await app(t, { plugin: false })
  const bound: object[] = []
  const run = async (
    input: Parameters<typeof setUpFromTerminal>[0] = {},
    environment: Record<string, string> = {},
  ) => {
    const result = await setUpFromTerminal(input, {
      post: running.setup,
      environment,
      bind: async ({ assistant, ...choice }) => {
        bound.push(choice)
        await running.bind(assistant as 'codex' | 'claude', choice)
      },
    })
    await running.settled()
    return result
  }
  return { ...computer, ...running, run, bound }
}

void test('an agent can set up ChatGPT from the first question to the last', async (t) => {
  const { run, bound, installs } = await terminal(t, { chatGpt: true, claude: true })
  const first = await run()
  assert.equal(first.question, 'Which should Job Applier use, ChatGPT or Claude?')
  assert.deepEqual(first.answers, ['ChatGPT', 'Claude'])
  assert.equal((await run({ answer: 'ChatGPT' })).next, 'wait')
  const asked = await run()
  assert.equal(asked.question, 'Should this thread be your main job application manager?')
  // The variable names the thread, but only the answer is consent.
  assert.deepEqual(bound, [])
  const unknown = await run({ answer: 'yes' })
  assert.match(unknown.question, /--thread/)
  const environment = { CODEX_THREAD_ID: thread }
  assert.match((await run({ answer: 'yes' }, environment)).question, /heartbeat.*--automation/)
  assert.deepEqual(bound, [])
  const done = await run({ answer: 'Yes', automation: 'hb-1' }, environment)
  assert.deepEqual([done.next, done.chosen], ['done', 'ChatGPT'])
  assert.deepEqual(bound, [{ thread, automation: 'hb-1' }])
  // The plugin is offered all along, and installed only on this answer.
  assert.match(done.assistants[0].state, /answer “Connect tools”/)
  assert.deepEqual(installs(), [])
  const connected = await run({ answer: 'connect tools' })
  assert.deepEqual(installs(), ['marketplace/add', 'plugin/install'])
  assert.doesNotMatch(connected.assistants[0].state, /Connect tools/)
})

void test('Claude is bound without a heartbeat, before its test task', async (t) => {
  const { run, bound, queue, started } = await terminal(t, { claude: true })
  assert.match((await run()).question, /plugin/)
  claudeHasPlugin()
  assert.match((await run()).question, /main job application manager/)
  await run({ answer: 'yes' }, { CLAUDE_CODE_SESSION_ID: thread })
  assert.deepEqual(bound, [{ thread, automation: undefined }])
  assert.match((await run()).question, /Send it any message/)
  assert.deepEqual(started(), [])
})

void test('no ends the thread question, and a wrong answer changes nothing', async (t) => {
  const { run, settings } = await terminal(t, { chatGpt: true })
  await run()
  await assert.rejects(run({ answer: 'maybe' }), /Should this thread/)
  await assert.rejects(run({ answer: 'Claude' }), /not installed/)
  assert.equal((await run({ answer: 'no' })).next, 'done')
  assert.deepEqual(JSON.parse(settings()!).withoutThread, ['codex'])
})

void test('neither installed names both downloads', async (t) => {
  const { run } = await terminal(t, {})
  const { question, next } = await run()
  assert.equal(next, 'install')
  assert.match(question, /ChatGPT.*Claude.*look at your data/)
})

void test('it talks to this computer only, and says when the app is not running', async () => {
  await assert.rejects(postSetup('https://example.org')({}), /local address/)
  const down = (() => Promise.reject(new Error('refused'))) as unknown as typeof fetch
  await assert.rejects(postSetup('http://127.0.0.1:9', down)({}), /not running/)
})
