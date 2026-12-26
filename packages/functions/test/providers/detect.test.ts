import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { assistantApps, chatGptApp, claudeApp } from '../../src/providers/adapters/apps.js'
import {
  installedAssistants,
  programOf,
  setMachineForTests,
  type Machine,
} from '../../src/providers/detect.js'

/** A Mac app's environment: almost no PATH, and only the files given. */
function machine(t: TestContext, files: string[], env: Machine['env'] = {}) {
  const asked: string[] = []
  setMachineForTests({
    env: { PATH: '/usr/bin:/bin:/usr/sbin:/sbin', ...env },
    home: '/Users/person',
    exists: (path) => {
      asked.push(path)
      return files.includes(path)
    },
  })
  t.after(() => setMachineForTests(null))
  return asked
}
const ids = () => installedAssistants().map(({ id }) => id)
const chatGpt = chatGptApp.paths[0]
const claude = claudeApp.paths[0]

void test('finds none, one or both, by absolute path only', (t) => {
  const asked = machine(t, [])
  assert.deepEqual(ids(), [])
  assert.ok(asked.length >= 4)
  assert.ok(asked.every((path) => path.startsWith('/')))
  machine(t, [chatGpt])
  assert.deepEqual(ids(), ['codex'])
  machine(t, [claude])
  assert.deepEqual(ids(), ['claude'])
  machine(t, [chatGpt, claude])
  assert.deepEqual(ids(), ['codex', 'claude'])
})

void test('finds an app in the person’s own Applications folder', (t) => {
  machine(t, ['/Users/person/Applications/Claude.app'])
  assert.equal(programOf(claudeApp), '/Users/person/Applications/Claude.app')
})

void test('a command-line install is not the desktop app', (t) => {
  machine(t, [
    '/opt/homebrew/bin/claude',
    '/usr/local/bin/codex',
    '/Users/person/.local/bin/claude',
  ])
  assert.deepEqual(ids(), [])
})

void test('an override replaces the search for every assistant', (t) => {
  machine(t, [chatGpt, claude, '/tmp/program'], { [chatGptApp.override]: '/tmp/program' })
  assert.equal(programOf(chatGptApp), '/tmp/program')
  assert.equal(programOf(claudeApp), null)
  machine(t, [chatGpt, claude], { [chatGptApp.override]: '/tmp/absent' })
  assert.deepEqual(ids(), [])
  assert.equal(new Set(assistantApps.map(({ override }) => override)).size, 2)
})
