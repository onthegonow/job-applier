import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { chosenProvider } from '../../src/providers/registry.js'
import {
  activeAssistant,
  automationRefusal,
  chooseAssistant,
  readSettings,
  textRefusal,
} from '../../src/providers/settings.js'
import { mac } from './setup-machine.test.js'
import { assistantApps, chatGptApp, claudeApp } from '../../src/providers/adapters/apps.js'
import {
  installedAssistants,
  programOf,
  setMachineForTests,
  type Machine,
} from '../../src/providers/detect.js'

const active = () => activeAssistant()?.id ?? null

void test('the choice is kept, and so is anything else in the file', (t) => {
  const { writeSettings, settings } = mac(t, { chatGpt: true, claude: true })
  writeSettings('{"later":{"kept":true}}')
  assert.equal(active(), null)
  chooseAssistant('claude')
  assert.equal(active(), 'claude')
  assert.deepEqual(JSON.parse(settings()!), { later: { kept: true }, provider: 'claude' })
  chooseAssistant('codex')
  assert.equal(chosenProvider(), 'codex')
})

void test('with both installed and no choice, nothing is assumed', (t) => {
  mac(t, { chatGpt: true, claude: true })
  assert.equal(active(), null)
  assert.match(textRefusal()!, /Choose an assistant/)
  assert.throws(chosenProvider, { code: 'unavailable' })
  assert.match(automationRefusal()!, /Choose an assistant/)
})

void test('one that is not installed cannot be chosen', (t) => {
  const { settings } = mac(t, { chatGpt: true })
  assert.equal(active(), 'codex')
  assert.throws(() => chooseAssistant('claude'), /not installed/)
  assert.throws(() => chooseAssistant('other'), /not known/)
  assert.equal(settings(), null)
})

void test('a chosen app that is removed later is never replaced by the other', (t) => {
  const { install } = mac(t, { chatGpt: true, claude: true })
  chooseAssistant('claude')
  install({ claude: false })
  assert.equal(active(), 'claude')
  assert.match(textRefusal()!, /Claude app is not installed/)
  assert.throws(chosenProvider, { code: 'unavailable' })
})

for (const text of ['{"provider":"cla', '', '[]', 'null', '{"provider":7}', '{"provider":"other"}'])
  void test('settings that read ' + JSON.stringify(text) + ' ask again', (t) => {
    const { root, writeSettings } = mac(t, { chatGpt: true })
    writeSettings(text)
    assert.equal(readSettings(), null)
    // Not even the only one installed: the file may have named the other.
    assert.equal(active(), null)
    assert.throws(chosenProvider, { code: 'unavailable' })
    chooseAssistant('codex')
    assert.equal(active(), 'codex')
    const kept = join(root, 'local/settings.json.unreadable')
    assert.ok(existsSync(kept))
    assert.equal(readFileSync(kept, 'utf8'), text)
  })

void test('mail, LinkedIn and forms run on either assistant', (t) => {
  mac(t, { chatGpt: true, claude: true })
  chooseAssistant('claude')
  assert.equal(textRefusal(), null)
  assert.equal(automationRefusal(), null)
  chooseAssistant('codex')
  assert.equal(automationRefusal(), null)
})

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
