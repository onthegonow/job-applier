import assert from 'node:assert/strict'
import { pikkuScenarioStep } from '#pikku/scenarios'
import { page } from '../lib/fixtures/flows/calls.js'

export type AppVersions = { installed: string; latest: string }

export const seesNoNotice = pikkuScenarioStep<void, AppVersions>({
  name: 'seesNoNotice',
  description: 'sees no notice of a new version',
  virtualUser: true,
  default: async (_services, _data, { scenarioStep }) => {
    const { installed, available } = await page(scenarioStep).post('/editor/updates', {})
    assert.equal(available, false)
    return { installed, latest: `${Number(installed.split('.')[0]) + 1}.0.0` }
  },
})

export const macAppFindsAVersion = pikkuScenarioStep<AppVersions, { checkedMs: number }>({
  name: 'macAppFindsAVersion',
  description: 'the Mac app finds a new version, and the page shows it',
  default: async (_services, { installed, latest }, { scenarioStep }) => {
    const { post } = page(scenarioStep)
    const started = Date.now()
    await post('/editor/updates/found', { latest, notes: 'Synthetic notes' })
    const { checkedMs, ...shown } = await post('/editor/updates', {})
    assert.deepEqual(shown, { installed, latest, notes: 'Synthetic notes', available: true })
    assert.ok(checkedMs! >= started, 'the time of this check')
    return { checkedMs: checkedMs! }
  },
})

export const refusesWhatIsNoVersion = pikkuScenarioStep<AppVersions, { status: number }>({
  name: 'refusesWhatIsNoVersion',
  description: 'what is no version is refused and changes nothing',
  default: async (_services, { latest }, { scenarioStep }) => {
    const { post, request } = page(scenarioStep)
    const found = { latest: '<b>9</b>', notes: null }
    const { status } = await request('POST', '/editor/updates/found', found)
    assert.ok(status >= 400 && status < 500, `It was answered with ${status}.`)
    assert.equal((await post('/editor/updates', {})).latest, latest)
    return { status }
  },
})

export const noticeGoesOnceInstalled = pikkuScenarioStep<AppVersions, { available: boolean }>({
  name: 'noticeGoesOnceInstalled',
  description: 'the notice goes once the new version is installed',
  default: async (_services, { installed }, { scenarioStep }) => {
    const { post } = page(scenarioStep)
    await post('/editor/updates/found', { latest: installed, notes: null })
    const now = await post('/editor/updates', {})
    assert.deepEqual([now.latest, now.available], [installed, false])
    return { available: now.available }
  },
})
