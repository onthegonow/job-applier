// The Mac app finds a new version and tells the server. The page then shows its notice.
import assert from 'node:assert/strict'
import type { Flow } from './runner.js'

export const updateNotice: Flow = {
  name: 'update-notice',
  title: 'A person sees that a new version is there',
  async run({ api, step }) {
    const read = () => api.post('/editor/updates', {})
    const { installed, available } = await read()
    assert.equal(available, false, 'no notice yet')
    const latest = `${Number(installed.split('.')[0]) + 1}.0.0`
    const started = Date.now()

    await step('a new version is found', async () => {
      await api.post('/editor/updates/found', { latest, notes: 'Synthetic notes' })
      const { checkedMs, ...shown } = await read()
      assert.deepEqual(shown, { installed, latest, notes: 'Synthetic notes', available: true })
      assert.ok(checkedMs! >= started, 'the time of this check')
    })

    await step('what is no version changes nothing', async () => {
      const found = { latest: '<b>9</b>', notes: null }
      const { status } = await api.request('POST', '/editor/updates/found', found)
      assert.ok(status >= 400 && status < 500, `It was answered with ${status}.`)
      assert.equal((await read()).latest, latest)
    })

    await step('the notice goes once it is installed', async () => {
      await api.post('/editor/updates/found', { latest: installed, notes: null })
      const now = await read()
      assert.deepEqual([now.latest, now.available], [installed, false])
    })
  },
}
