import assert from 'node:assert/strict'
import { pikkuScenarioStep } from '#pikku/scenarios'
import type { HealthProspects } from '../../src/health-outreach/prospects.schemas.js'
import type { z } from 'zod'
import { clinics, clinicSearch, foundClinics } from '../lib/fixtures/areas/health.js'
import { eventually, page, plugin } from '../lib/fixtures/flows/calls.js'

const domain = 'longevity.example'
const found = { checkedAt: '2026-12-30', clinics }
const own = { notes: 'Ask for the founder', draft: 'Hello, I read about your third site.' }

const bring = () =>
  plugin().tool<{ added: number; updated: number; refused: unknown[] }>('addHealthProspects', found)
const trackedJobs = async () => {
  const { jobs } = await plugin().tool<{ jobs: { company: string; status: string }[] }>(
    'readJobTracker',
  )
  return JSON.stringify(jobs.map(({ company, status }) => [company, status]))
}

export type Tracked = { jobs: string }

export const bringsClinics = pikkuScenarioStep<void, Tracked>({
  name: 'bringsClinics',
  description: 'adds the clinics it found, with the app’s own tool',
  virtualUser: true,
  default: async () => {
    const jobs = await trackedJobs()
    assert.deepEqual(await bring(), { added: 3, updated: 0, refused: [] })
    return { jobs }
  },
})

export const writesToAClinic = pikkuScenarioStep<void, { status: string }>({
  name: 'writesToAClinic',
  description: 'picks a clinic, writes a message and notes, and says that it was sent',
  virtualUser: true,
  default: async (_services, _data, { scenarioStep }) => {
    const { post } = page(scenarioStep)
    const change = (values: object) => post('/health-outreach/change', { domain, ...values })
    assert.equal((await change({ status: 'In review' })).status, 'In review')
    await change(own)
    const { status, contactedAt } = await change({ status: 'Applied' })
    assert.ok(contactedAt)
    return { status }
  },
})

export const bringsClinicsAgain = pikkuScenarioStep<void, { updated: number }>({
  name: 'bringsClinicsAgain',
  description: 'brings the same clinics again after another search',
  virtualUser: true,
  default: async () => {
    const { added, updated } = await bring()
    assert.deepEqual([added, updated], [0, 3])
    return { updated }
  },
})

export const findsTheirClinicAsLeft = pikkuScenarioStep<Tracked, { deleted: boolean }>({
  name: 'findsTheirClinicAsLeft',
  description: 'finds the clinic as they left it and the tracker without it, then deletes it',
  virtualUser: true,
  default: async (_services, { jobs }, { scenarioStep }) => {
    const { post } = page(scenarioStep)
    const read = async (): Promise<z.infer<typeof HealthProspects>['prospects']> =>
      (await post('/health-outreach/read', {})).prospects
    const { status, notes, draft } = (await read()).find((each) => each.domain === domain)!
    assert.deepEqual({ status, notes, draft }, { status: 'Applied', ...own })
    assert.equal(await trackedJobs(), jobs)
    const { deleted } = await post('/health-outreach/delete', { domain })
    assert.equal((await read()).length, 2)
    return { deleted }
  },
})

export const asksForClinics = pikkuScenarioStep<void, { runId: string }>({
  name: 'asksForClinics',
  description: 'picks a city and a kind, says what they offer, and starts the search',
  virtualUser: true,
  default: async (_services, _data, { scenarioStep }) => {
    const { post } = page(scenarioStep)
    const { started, run } = await post('/health-outreach/search/start', clinicSearch)
    assert.deepEqual([started, run.state], [true, 'running'])
    // A second press gives the search that runs.
    const again = await post('/health-outreach/search/start', {
      ...clinicSearch,
      city: 'Elsewhere',
    })
    assert.deepEqual([again.started, again.run.runId], [false, run.runId])
    return { runId: run.runId }
  },
})

export const seesTheClinicsFound = pikkuScenarioStep<void, { added: number }>({
  name: 'seesTheClinicsFound',
  description: 'sees the new clinics, one with a contact and a draft and one marked for homeopathy',
  virtualUser: true,
  default: async (_services, _data, { scenarioStep }) => {
    const { post } = page(scenarioStep)
    const run = await eventually('the end of the search', async () => {
      const { run } = await post('/health-outreach/search/read', {})
      return run?.state !== 'running' && run
    })
    assert.deepEqual([run.state, run.found, run.alreadyListed, run.checked], ['done', 3, 1, 2])
    const { prospects } = await post('/health-outreach/read', {})
    const seen = foundClinics.map(({ domain }) => {
      const { glp1, status, homeopathy, people, draft } = prospects.find(
        (each) => each.domain === domain,
      )!
      const names = people.map(({ name }) => name)
      return { domain, glp1: glp1.status, status, homeopathy: homeopathy.status, names, draft }
    })
    assert.deepEqual(seen, foundClinics)
    return { added: run.added.length }
  },
})
