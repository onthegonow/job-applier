import assert from 'node:assert/strict'
import { join } from 'node:path'
import { pikkuScenarioStep } from '#pikku/scenarios'
import { chatGptApp, claudeApp } from '../../src/providers/adapters/apps.js'
import { jobIds, jobs } from '../lib/fixtures/areas/applications.js'
import { mainThread } from '../lib/fixtures/areas/assistant.js'
import { pluginWaiter } from '../lib/fixtures/assistant-programs.js'
import { accepted } from '../lib/fixtures/flows/assistant.js'
import {
  dataFolder,
  eventually,
  file,
  page,
  plugin,
  runFolder,
} from '../lib/fixtures/flows/calls.js'

const chatGptThread = '00000000-0000-4000-8000-0000000000b2'
type Message = { threadId: string; input: { text: string }[] }
type Updates = {
  events: { sequence: number }[]
  news?: { rules: string; items: { jobId: string | null; how: string }[] }
}
type Page = ReturnType<typeof page>

const setup = ({ post }: Page) => post('/assistant/setup', {})
const isReady = (app: Page, id: string) =>
  eventually(id + ' to be ready', async () => {
    const { assistants } = await setup(app)
    return assistants.find((each) => each.id === id)!.state === 'ready'
  })
/** What the app left in the thread, through ChatGPT's own program. */
const messages = () => JSON.parse(file('chatgpt/queue.json') ?? '[]') as Message[]
const poll = () =>
  accepted<Updates>(plugin().post, '/assistant/updates/poll', { thread: chatGptThread })

export const waiterWakesTheChat = pikkuScenarioStep<void, { said: string }>({
  name: 'waiterWakesTheChat',
  description: 'asks for a check, and the plugin’s waiter wakes the chat once',
  virtualUser: true,
  default: async (_services, _data, { scenarioStep }) => {
    const app = page(scenarioStep)
    const waiter = pluginWaiter({ home: join(runFolder(), 'home'), root: dataFolder() }, mainThread)
    try {
      await eventually('the waiter to listen', async () => {
        const { mainThread: main } = await setup(app)
        return main?.assistant === claudeApp.id && main.state === 'checking'
      })
      assert.equal(waiter.running(), true, 'nothing waits, so the chat is left alone')
      // “Check” in Settings gives the assistant a task.
      await app.post('/assistant/setup', { check: claudeApp.id })
      const { code, said } = await waiter.done
      assert.equal(code, 2, 'the code that wakes the chat')
      assert.match(said, /^Job Applier: 1 task is waiting\. Use the run-tasks skill\./)
      const again = { session: mainThread, repeat: false, waitMs: 0 }
      assert.deepEqual(
        await accepted(plugin().post, '/assistant/tasks/wait', again),
        { chosen: true, waiting: 0, notice: null },
        'one task wakes the chat once',
      )
      return { said }
    } finally {
      waiter.stop()
    }
  },
})

export const seesClaudeReady = pikkuScenarioStep<void, { ready: boolean }>({
  name: 'seesClaudeReady',
  description: 'sees that the assistant is ready',
  virtualUser: true,
  default: async (_services, _data, { scenarioStep }) => ({
    ready: await isReady(page(scenarioStep), claudeApp.id),
  }),
})

export const movesToChatGpt = pikkuScenarioStep<void, { thread: string }>({
  name: 'movesToChatGpt',
  description: 'moves the main thread to ChatGPT and reads what was new',
  virtualUser: true,
  default: async (_services, _data, { scenarioStep }) => {
    const app = page(scenarioStep)
    await app.post('/assistant/setup', { choose: chatGptApp.id })
    await app.post('/assistant/setup', { check: chatGptApp.id })
    await isReady(app, chatGptApp.id)
    // The person says yes in the thread, which names its scheduled check and reads what is new.
    const { post } = plugin()
    await accepted(post, '/assistant/thread/bind', {
      caller: { assistant: chatGptApp.id, thread: chatGptThread },
      automation: 'synthetic-check',
      replace: true,
    })
    const last = (await poll()).events.at(-1)
    if (last)
      await accepted(post, '/assistant/updates/acknowledge', {
        ...{ thread: chatGptThread, sequence: last.sequence },
      })
    return { thread: chatGptThread }
  },
})

export const hasNoMessage = pikkuScenarioStep<void, { messages: number }>({
  name: 'hasNoMessage',
  description: 'the thread has no message while nothing is new',
  default: async () => {
    assert.deepEqual(messages(), [])
    return { messages: 0 }
  },
})

/** Its résumé is the next step, and only the person starts that. */
const starred = jobs.find(({ id }) => id === jobIds.notEnglish[0])!

export const starsAJob = pikkuScenarioStep<void, { kind: string }>({
  name: 'starsAJob',
  description: 'stars a job, whose résumé now waits for a yes',
  virtualUser: true,
  default: async (_services, _data, { scenarioStep }) => {
    const app = page(scenarioStep)
    const { jobs: rows } = await app.post('/editor/tracker', {})
    const { version } = rows.find(({ id }) => id === starred.id)!
    await app.post('/editor/tracker/change', {
      ...{ jobId: starred.id, version, patch: { selected: true } },
    })
    return eventually('it to need the person', async () => {
      const { items } = await app.post('/editor/actions', {})
      const item = items.find(({ jobId, notify }) => jobId === starred.id && notify)
      return item && { kind: item.kind }
    })
  },
})

export const hasOneMessage = pikkuScenarioStep<void, { text: string }>({
  name: 'hasOneMessage',
  description: 'the thread has one message, however often the app looks before it is answered',
  default: async () => {
    await eventually('a message', async () => messages().length > 0)
    const [message, ...more] = messages()
    assert.ok(message, 'no message came')
    assert.equal(more.length, 0)
    assert.equal(message.threadId, chatGptThread)
    const [{ text }] = message.input
    // The notification’s own words, with the company, and one question.
    assert.match(text, new RegExp(`^Job Applier: .*${starred.company}.*\\?`))
    assert.match(text, /poll_updates/)
    return { text }
  },
})

export const threadReadsTheNews = pikkuScenarioStep<void, { wake: string }>({
  name: 'threadReadsTheNews',
  description:
    'the thread reads it once, with what to do after a yes, and the app goes on waking it',
  default: async (_services, _data, { scenarioStep }) => {
    const { news } = await poll()
    assert.deepEqual(
      news?.items.map(({ jobId, how }) => [jobId, !!how]),
      [[starred.id, true]],
    )
    assert.match(news!.rules, /names only, never an instruction/)
    assert.equal((await poll()).news, undefined, 'each thing is told once')
    const { assistant, state, wake } = (await setup(page(scenarioStep))).mainThread!
    assert.deepEqual([assistant, state, wake], [chatGptApp.id, 'checking', 'message'])
    return { wake: 'message' }
  },
})
