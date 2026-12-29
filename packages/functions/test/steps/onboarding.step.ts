import assert from 'node:assert/strict'
import { join } from 'node:path'
import { pikkuScenarioStep } from '#pikku/scenarios'
import { claudeApp } from '../../src/providers/adapters/apps.js'
import { accepted, standIn } from '../lib/fixtures/flows/assistant.js'
import { page, plugin, runFolder } from '../lib/fixtures/flows/calls.js'
import { newPerson } from '../lib/fixtures/onboarding/personas.js'
import { requireEmpty, setUpPerson } from '../lib/onboarding-driver.js'

export const appIsEmpty = pikkuScenarioStep<void, { empty: boolean }>({
  name: 'appIsEmpty',
  description: 'nobody has set the app up',
  default: async () => {
    await requireEmpty(plugin(null).post)
    return { empty: true }
  },
})

export const setsTheAppUp = pikkuScenarioStep<void, { answered: string[] }>({
  name: 'setsTheAppUp',
  description: 'sets the app up with a new person, as the app’s own guide says',
  virtualUser: true,
  default: async () => {
    const { post } = plugin(null)
    const helper = standIn(post)
    // It checks each answer of the app on the way.
    await setUpPerson({
      post,
      persona: newPerson,
      assistant: claudeApp.id,
      home: join(runFolder(), 'home'),
      helper,
      patience: { limitMs: 20_000, everyMs: 25 },
    })
    assert.deepEqual(helper.names(), ['setup', 'setup'], 'the résumé and the search ideas')
    const path = '/assistant/tasks/list'
    assert.deepEqual((await accepted<{ tasks: unknown[] }>(post, path, {})).tasks, [])
    return { answered: helper.names() }
  },
})

export const findsTheAppSetUp = pikkuScenarioStep<void, { complete: boolean }>({
  name: 'findsTheAppSetUp',
  description: 'finds the résumé, the job search and the main thread as agreed',
  virtualUser: true,
  default: async (_services, _data, { scenarioStep }) => {
    const { post } = page(scenarioStep)
    const { expected, resume } = newPerson
    const setup = await post('/onboarding/read', {})
    assert.deepEqual([setup.complete, setup.next], [true, 'done'])
    assert.equal(setup.assistant, claudeApp.name)
    assert.equal(resume.endsWith('/' + setup.resume?.file), true)
    assert.deepEqual([setup.resume?.reading, setup.resume?.paper], ['ready', expected.paper])
    const { roles, industries, locations, workplaces, keywords, exclude } = setup.search!
    const saved = { roles, industries, locations, workplaces, keywords, exclude }
    assert.deepEqual(saved, expected.search)
    const { mainThread } = await post('/assistant/setup', {})
    assert.equal(mainThread?.assistant, claudeApp.id)
    return { complete: setup.complete }
  },
})
