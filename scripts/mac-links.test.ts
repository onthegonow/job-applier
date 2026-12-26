// The script the Mac app adds to its window, run against a stand-in page, and
// what that window may call. Nothing here opens anything.
import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const script = readFileSync(join(import.meta.dir, '../apps/app/src-tauri/src/links.js'), 'utf8')

function click(href: string, target = '') {
  let listener: ((event: unknown) => void) | undefined
  const document = {
    addEventListener: (type: string, added: typeof listener, capture: boolean) => {
      // Before the shell plugin's own listener on `body`.
      expect(capture).toBe(true)
      if (type === 'click') listener = added
    },
  }
  new Function('document', script)(document)
  const link = { href, target }
  listener!({ target: { closest: () => link } })
  return link.target
}

test('links that ask for a new window stay away from the shell plugin', () => {
  // The plugin cancels `_blank` only, then calls a command the page may not use.
  expect(click('https://example.org/job', '_blank')).toBe('_new')
  expect(click('http://127.0.0.1:4567/app/workflows', '_blank')).toBe('_new')
})

test('other links and downloads are left alone', () => {
  expect(click('https://example.org/')).toBe('')
  expect(click('blob:http://127.0.0.1:4567/1234')).toBe('')
})

test('the page may only see and start an update', async () => {
  const shell = join(import.meta.dir, '../apps/app/src-tauri')
  const config = await Bun.file(join(shell, 'tauri.macos.conf.json')).json()
  // Naming the list leaves out Pikku's capability, which covers every loopback port.
  expect(config.app?.security?.capabilities).toEqual(['window', 'update'])
  const capability = await Bun.file(join(shell, 'capabilities/window.json')).json()
  expect(capability.permissions).toEqual([])
  expect(capability.remote).toBeUndefined()
  const update = await Bun.file(join(shell, 'capabilities/update.json')).json()
  expect(update.remote).toEqual({ urls: ['http://127.0.0.1:*'] })
  expect(update.permissions).toEqual([
    'allow-update-state',
    'allow-update-check',
    'allow-update-install',
    'allow-update-invite',
    'allow-update-unsaved',
    'allow-update-by-hand',
    'allow-server-retry',
  ])
})
