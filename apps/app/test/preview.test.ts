import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { leavesPreview, refusedInPreview } from '../src/lib/preview'

const page = 'http://127.0.0.1:7114/app'
const messages = JSON.parse(readFileSync(new URL('../messages/en.json', import.meta.url), 'utf8'))

void test('the banner and refusal use the agreed words', () => {
  assert.equal(
    messages.mac__previewBanner,
    'Preview copy. Changes here stay in this copy, and nothing is sent.',
  )
  assert.equal(
    messages.mac__previewRefused,
    'This is a preview copy. Sending, form filling and syncing are turned off.',
  )
})
void test('links that leave the app are stopped and pages inside it are not', () => {
  for (const [href, target] of [
    ['https://www.linkedin.com/jobs/view/42/', ''],
    ['mailto:synthetic@example.com', ''],
    ['codex://threads/1', ''],
    ['/app/resume', '_blank'],
  ])
    assert.equal(leavesPreview(href, target, page), true, href)
  assert.equal(leavesPreview('/app/resume', '', page), false)
  assert.equal(leavesPreview('blob:http://127.0.0.1:7114/x', '', page), false)
})
void test('only a preview refusal replaces an action’s own error', () => {
  assert.equal(refusedInPreview(Object.assign(new Error('x'), { status: 423 })), true)
  assert.equal(refusedInPreview(Object.assign(new Error('x'), { status: 409 })), false)
  assert.equal(refusedInPreview(new Error('offline')), false)
})
