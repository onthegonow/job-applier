// A new person's first run: the main thread, the assistant, their résumé, the jobs they want.
import assert from 'node:assert/strict'
import { claudeApp } from '../../src/providers/adapters/apps.js'
import { makeHome } from '../lib/fixtures/onboarding/home.js'
import { personas } from '../lib/fixtures/onboarding/personas.js'
import { requireEmpty, setUpPerson } from '../lib/onboarding-driver.js'
import type { Flow } from './runner.js'

// Two résumés are on this person's Mac, and the newest is not theirs.
const persona = personas.find(({ name }) => name === 'chief-of-staff')!

export const onboarding: Flow = {
  name: 'onboarding',
  title: 'A new person sets up the app with their assistant',
  data: 'empty',
  prepare: async ({ home }) => makeHome(home, persona),
  async run({ api, assistant, plugin, folders, step, log, until }) {
    await step('the app is empty', () => requireEmpty(plugin))
    // It follows the app's own guide, and checks each answer on the way.
    await step('set up', () =>
      setUpPerson({
        post: plugin,
        persona,
        assistant: claudeApp.id,
        home: folders.home,
        helper: assistant,
        tell: ({ who, text }) => log(`${who}: ${text}`),
        patience: { limitMs: 20_000, everyMs: 25 },
      }),
    )
    assert.deepEqual(assistant.names(), ['setup', 'setup'], 'the résumé and the search ideas')

    await step('read back what the pages show', async () => {
      const { expected } = persona
      const setup = await api.post('/onboarding/read', {})
      assert.deepEqual([setup.complete, setup.next], [true, 'done'])
      assert.equal(setup.assistant, claudeApp.name)
      assert.equal(persona.resume.endsWith('/' + setup.resume?.file), true)
      assert.deepEqual([setup.resume?.reading, setup.resume?.paper], ['ready', expected.paper])
      const { roles, locations, workplaces, keywords, exclude } = setup.search!
      assert.deepEqual({ roles, locations, workplaces, keywords, exclude }, expected.search)
      const { mainThread } = await api.post('/assistant/setup', {})
      assert.equal(mainThread?.assistant, claudeApp.id)
    })
    await until('no task to be left', async () => !(await assistant.work()))
  },
}
