import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { chosenProvider } from '../../src/providers/registry.js'
import {
  activeAssistant,
  automationRefusal,
  chooseAssistant,
  readSettings,
  textRefusal,
} from '../../src/providers/settings.js'
import { mac } from './setup-machine.test.js'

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

void test('mail, LinkedIn and forms say plainly that they do not run on Claude', (t) => {
  mac(t, { chatGpt: true, claude: true })
  chooseAssistant('claude')
  assert.equal(textRefusal(), null)
  assert.equal(automationRefusal(), 'This is not available with Claude yet.')
  chooseAssistant('codex')
  assert.equal(automationRefusal(), null)
})
