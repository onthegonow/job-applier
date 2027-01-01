// The person's assistant, as an actor: it collects tasks over the plugin's routes and answers them
// from fixtures.
import assert from 'node:assert/strict'
import { pikkuScenarioStep } from '#pikku/scenarios'
import { accepted, standIn } from '../lib/fixtures/flows/assistant.js'
import { mainThread } from '../lib/fixtures/areas/assistant.js'
import { answers, inBetween } from '../lib/fixtures/flows/answers.js'
import { eventually, page, plugin } from '../lib/fixtures/flows/calls.js'

/** A stand-in that knows these answers, and what it noted while it gave them. */
export function assistantFor(names: string[]) {
  const assistant = standIn(plugin().post, mainThread)
  const notes: string[] = []
  const note = (text: string) => void notes.push(text)
  for (const name of new Set(names)) {
    const known = answers[name]
    if (!known) throw new Error(`answers.ts has no answer called “${name}”.`)
    const { answer } = known
    assistant.on({
      ...known,
      name,
      answer: typeof answer === 'function' ? (task) => answer(task, note) : answer,
    })
  }
  assistant.on({ ...inBetween, name: 'in between' })
  return { assistant, notes }
}

/** `prompts` are the tasks as the app gave them, and `notes` what the answers kept. */
export type AnsweredTasks = { answered: string[]; prompts: string[]; notes: string[] }

export const answersTasks = pikkuScenarioStep<{ tasks: string[] }, AnsweredTasks>({
  name: 'answersTasks',
  description: 'does exactly these tasks, in this order',
  template: 'answers {tasks}',
  virtualUser: true,
  default: async (_services, { tasks }) => {
    const { assistant, notes } = assistantFor(tasks)
    const next = () => tasks[assistant.names().length]
    await eventually(`the app to ask for these tasks: ${tasks.join(', ')}`, async () => {
      await assistant.work()
      return !next()
    }).catch((error: unknown) => {
      if (!next()) throw error
      const done = assistant.names().join(', ') || 'nothing'
      throw new Error(`The task “${next()}” did not come. Answered so far: ${done}.`, {
        cause: error,
      })
    })
    assert.deepEqual(assistant.names(), tasks)
    return { answered: assistant.names(), prompts: assistant.answered.map((a) => a.prompt), notes }
  },
})

export const hasNothingToDo = pikkuScenarioStep<void, { waiting: number }>({
  name: 'hasNothingToDo',
  description: 'has no task left',
  virtualUser: true,
  default: async () => {
    const { assistant } = assistantFor([])
    while (await assistant.work());
    const path = '/assistant/tasks/list'
    const { tasks } = await accepted<{ tasks: unknown[] }>(plugin().post, path, {})
    assert.deepEqual(tasks, [])
    return { waiting: tasks.length }
  },
})

export const runsSchedule = pikkuScenarioStep<{ name: string }, { ran: string }>({
  name: 'runsSchedule',
  description: 'the app’s own schedule runs',
  template: 'the schedule {name} runs',
  default: async (_services, { name }, { scenarioStep }) => {
    const { status, body } = await page(scenarioStep).request('POST', '/rpc/scenarioRunSchedule', {
      data: { name },
    })
    assert.deepEqual([status, body], [200, { ran: name }])
    return { ran: name }
  },
})
