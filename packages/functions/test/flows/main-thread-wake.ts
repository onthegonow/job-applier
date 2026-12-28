// Work appears, and the main thread hears of it without a person. Claude's chat has the plugin's
// waiter beside it, which asks the app again and again and ends when a task waits. ChatGPT has no
// waiter: the app leaves a message in the thread through ChatGPT's own program.
import assert from 'node:assert/strict'
import { chatGptApp, claudeApp } from '../../src/providers/adapters/apps.js'
import { peerRole } from '../lib/fixtures/areas/peers.js'
import { chatGptProgram, pluginWaiter } from '../lib/fixtures/assistant-programs.js'
import { accepted } from './assistant.js'
import type { Flow } from './runner.js'

const chatGptThread = '00000000-0000-4000-8000-0000000000b2'
type Message = { threadId: string; input: { text: string }[] }

export const mainThreadWake: Flow = {
  name: 'main-thread-wake',
  title: 'The main thread wakes when work appears, in Claude and in ChatGPT',
  async prepare({ env, program, put }) {
    put('chatgpt/plan.json', '{}')
    env[chatGptApp.override] = program('chatgpt/program', chatGptProgram)
    // The app looks twenty times whether its message was read. This gives the flow 20 seconds.
    env.LIVE_SERVER_PAUSE_MS = '1000'
  },
  async run({ api, assistant, plugin, folders, file, step, schedule, until }) {
    const setup = () => api.post('/assistant/setup', {})
    const stateOf = async (id: string) =>
      (await setup()).assistants.find((each) => each.id === id)!.state

    await step('Claude’s waiter wakes its chat', async () => {
      const waiter = pluginWaiter(folders, assistant.thread)
      try {
        await until('the waiter to listen', async () => {
          const { mainThread } = await setup()
          return mainThread?.assistant === claudeApp.id && mainThread.state === 'checking'
        })
        assert.equal(waiter.running(), true, 'nothing waits, so the chat is left alone')
        // “Check” in Settings gives the assistant a task.
        await api.post('/assistant/setup', { check: claudeApp.id })
        const { code, said } = await waiter.done
        assert.equal(code, 2, 'the code that wakes the chat')
        assert.match(said, /^Job Applier: 1 task is waiting\. Use the run-tasks skill\./)
      } finally {
        waiter.stop()
      }
      const again = { session: assistant.thread, repeat: false, waitMs: 0 }
      assert.deepEqual(
        await accepted(plugin, '/assistant/tasks/wait', again),
        { chosen: true, waiting: 0 },
        'one task wakes the chat once',
      )
      assistant.on({ name: 'check', kind: 'text', when: /19 plus 23/, answer: { sum: 42 } })
      await until('the check to pass', async () => (await stateOf(claudeApp.id)) === 'ready')
      assert.deepEqual(assistant.names(), ['check'])
    })

    const messages = () => JSON.parse(file('chatgpt/queue.json') ?? '[]') as Message[]
    const poll = () =>
      accepted<{ events: { sequence: number; summary: string }[] }>(
        plugin,
        '/assistant/updates/poll',
        { thread: chatGptThread },
      )
    await step('move to a ChatGPT thread', async () => {
      await api.post('/assistant/setup', { choose: chatGptApp.id })
      await api.post('/assistant/setup', { check: chatGptApp.id })
      await until('ChatGPT to be ready', async () => (await stateOf(chatGptApp.id)) === 'ready')
      // The person says yes in the thread, which names its scheduled check and reads what is new.
      await accepted(plugin, '/assistant/thread/bind', {
        caller: { assistant: chatGptApp.id, thread: chatGptThread },
        automation: 'synthetic-check',
        replace: true,
      })
      const { events } = await poll()
      const last = events.at(-1)
      if (last)
        await accepted(plugin, '/assistant/updates/acknowledge', {
          thread: chatGptThread,
          sequence: last.sequence,
        })
      await schedule('wakeWaitingThread')
      assert.deepEqual(messages(), [], 'nothing is new')
    })

    await step('the app leaves ChatGPT’s thread a message', async () => {
      // The stand-in answers every task with a sum, so this study fails. That is news.
      const { study } = await api.post('/peers/start', { ...peerRole, origin: 'page' })
      await until('the study to fail', async () => {
        const now = await api.post('/peers/read', { studyId: study.id })
        return now.study.state === 'failed'
      })
      const [message] = await until('the message', async () => {
        if (messages().length) return messages()
        // Both run every few minutes. The first may look just before the run has ended.
        await schedule('pollOutcomes')
        await schedule('wakeWaitingThread')
        return false
      })
      assert.equal(message.threadId, chatGptThread)
      assert.match(message.input[0].text, /^Scheduled check: Job Applier has something new\./)
      assert.match(message.input[0].text, /poll_updates/)
      await schedule('wakeWaitingThread')
      assert.equal(messages().length, 1, 'one message until the thread answers')

      const { events } = await poll()
      assert.ok(
        events.some(({ summary }) => summary === 'studyRolePeers · failed'),
        'the thread reads what happened',
      )
      const { mainThread } = await setup()
      const { assistant: id, state, wake } = mainThread!
      assert.deepEqual([id, state, wake], [chatGptApp.id, 'checking', 'message'])
    })
  },
}
