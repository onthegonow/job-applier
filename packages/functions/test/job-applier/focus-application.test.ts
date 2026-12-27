import { test } from 'node:test'
import assert from 'node:assert/strict'
import { runInNewContext } from 'node:vm'
import { focusApplicationTab } from '../../src/job-applier/storage.js'
import { focusScript } from '../../src/job-applier/focus-application.js'

const target = 'https://example.org/jobs/42/application'
const marker = 'http://127.0.0.1:7104/app#job-applier-window'

// Evaluate the packaged code against browser doubles, without macOS permissions or real tabs.
function simulate(groups: string[][], name = 'com.brave.Browser') {
  const activated: number[] = []
  const windows = groups.map((urls, i) => {
    const tabs = Object.assign(
      urls.map((url) => ({ url: () => url })),
      { url: () => urls },
    )
    return {
      id: () => i,
      tabs,
      activeTabIndex: 1,
      currentTab: tabs[0],
      get activeTab() {
        return tabs[this.activeTabIndex - 1]
      },
      minimized: () => false,
      miniaturized: () => false,
      set index(n: number) {
        activated.push(i)
        windows.splice(windows.indexOf(this), 1)
        windows.splice(n - 1, 0, this)
      },
    }
  })
  const app = {
    windows: Object.assign(() => windows, windows),
    running: () => true,
    activate() {
      Object.assign(this.windows, windows)
    },
  }
  const focused = runInNewContext(focusScript + '\nrun([target, marker])', {
    target,
    marker,
    Application: () => app,
    ObjC: { import: () => {}, unwrap: (v: unknown) => v },
    $: { NSWorkspace: { sharedWorkspace: { runningApplications: [{ bundleIdentifier: name }] } } },
  })
  return { focused, activated }
}
void test('focus prefers a single dedicated window and preserves ambiguous or missing tabs', async () => {
  assert.deepEqual(simulate([[target], [marker, target]]), { focused: true, activated: [1] })
  assert.deepEqual(simulate([[target], [target]]), { focused: false, activated: [] })
  assert.deepEqual(simulate([[marker, target, target]]), { focused: false, activated: [] })
  assert.deepEqual(simulate([[marker, target + '2']]), { focused: false, activated: [] })
  assert.equal(simulate([[marker, target]], 'com.apple.Safari').focused, true)
  assert.equal(simulate([[target]], 'com.google.Chrome').focused, true)
  assert.equal(await focusApplicationTab('file:///example'), false)
  assert.equal(await focusApplicationTab('https://example.org/[redacted]'), false)
})
