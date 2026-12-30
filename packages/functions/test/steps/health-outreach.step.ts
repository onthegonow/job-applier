import assert from 'node:assert/strict'
import { pikkuScenarioStep } from '#pikku/scenarios'
import type { HealthProspects } from '../../src/health-outreach/prospects.schemas.js'
import type { z } from 'zod'
import { clinics } from '../lib/fixtures/areas/health.js'
import { page, plugin } from '../lib/fixtures/flows/calls.js'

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

export const writesToAClinic = pikkuScenarioStep<void, { state: string }>({
  name: 'writesToAClinic',
  description: 'keeps a clinic, writes a message and notes, and says that it was sent',
  virtualUser: true,
  default: async (_services, _data, { scenarioStep }) => {
    const { post } = page(scenarioStep)
    const change = (values: object) => post('/health-outreach/change', { domain, ...values })
    assert.equal((await change({ state: 'kept' })).state, 'kept')
    await change(own)
    const { state, contactedAt } = await change({ state: 'contacted' })
    assert.ok(contactedAt)
    return { state }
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
    const { state, notes, draft } = (await read()).find((each) => each.domain === domain)!
    assert.deepEqual({ state, notes, draft }, { state: 'contacted', ...own })
    assert.equal(await trackedJobs(), jobs)
    const { deleted } = await post('/health-outreach/delete', { domain })
    assert.equal((await read()).length, 2)
    return { deleted }
  },
})
