import assert from 'node:assert/strict'
import { join } from 'node:path'
import { pikkuScenarioStep } from '#pikku/scenarios'
import { claudeApp } from '../../src/providers/adapters/apps.js'
import { bakerBranch, bakerJob } from '../lib/fixtures/areas/documents.js'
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

export const letsClaudeAskLess = pikkuScenarioStep<void, { off: boolean }>({
  name: 'letsClaudeAskLess',
  description: 'lets Claude run the app without asking, and has it ask again',
  virtualUser: true,
  default: async (_services, _data, { scenarioStep }) => {
    const { post } = page(scenarioStep)
    const answer = async (input: { unasked?: boolean }) =>
      (await post('/assistant/setup', input)).assistants.map(({ questions }) => questions?.off)
    // ChatGPT is never offered this.
    assert.deepEqual(await answer({}), [undefined, null])
    assert.deepEqual(await answer({ unasked: true }), [undefined, true])
    assert.deepEqual(await answer({ unasked: false }), [undefined, false])
    return { off: false }
  },
})

export const makesABranch = pikkuScenarioStep<void, { branchId: string }>({
  name: 'makesABranch',
  description:
    'chooses a role and an industry, deletes the rest, makes their résumé branch and opens it',
  virtualUser: true,
  default: async (_services, _data, { scenarioStep }) => {
    const { post } = page(scenarioStep)
    const { roles, industries, version } = await post('/search/targets/read', {})
    const { role, industry } = bakerBranch
    const names = (list: { name: string }[]) => list.map(({ name }) => name)
    const deleted = { roles: names(roles), titles: [], industries: names(industries) }
    const chosen = { roles: [{ ...role, active: true }], industries: [{ name: industry }] }
    const saved = await post('/search/targets/save', { ...chosen, deleted, version })
    const suggested = names([...saved.suggested.roles, ...saved.suggested.industries])
    assert.ok(![...deleted.roles, ...deleted.industries].some((name) => suggested.includes(name)))
    const pair = { role: role.name, industry }
    const { branches } = await post('/resume/branches/create', pair)
    const { resume, ...first } = branches[0]
    assert.deepEqual(first, pair)
    assert.ok(resume)
    const { forks } = await post('/editor/getComparison', {})
    const { region } = forks.find(({ id }) => id === resume.id)!
    const opened = await post('/editor/getResume', { region, fork: resume.id })
    const main = await post('/editor/getResume', { region })
    assert.deepEqual(opened.fields, main.fields, 'it starts as an exact copy')
    return { branchId: resume.id }
  },
})

export const startsAJobFromIt = pikkuScenarioStep<{ branchId: string }, { jobId: string }>({
  name: 'startsAJobFromIt',
  description: 'adds a job it was told about and starts its résumé from that branch',
  virtualUser: true,
  default: async (_services, { branchId }) => {
    const { tool } = plugin()
    const { jobId } = await tool<{ jobId: string }>('addJob', bakerJob)
    // The posting names no industry in these words, so the assistant offers the branch by meaning.
    const fork = { jobId, parent: branchId }
    const { resume } = await tool<{ resume: { parent: string } }>('forkResume', fork)
    assert.equal(resume.parent, branchId)
    return { jobId }
  },
})
