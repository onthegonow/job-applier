import { test } from 'node:test'
import assert from 'node:assert/strict'
import messages from '../messages/en.json'
import { unsent } from '../src/lib/draft'
import { leavesPreview, refusedInPreview, whatFailed } from '../src/lib/preview'

const page = 'http://127.0.0.1:7114/app'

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
void test('a failed action says what the server refused, and nothing technical', () => {
  const fallback = 'It did not work.' as Parameters<typeof whatFailed>[1]
  const failed = (name: string, status: number) =>
    whatFailed(Object.assign(new Error('Install Claude first.'), { name, status }), fallback)
  assert.equal(failed('ConflictError', 409), 'Install Claude first.')
  assert.equal(failed('BadRequestError', 400), 'Install Claude first.')
  assert.equal(failed('ValidationError', 422), fallback)
  assert.equal(failed('PreviewError', 423), messages.mac__previewRefused)
  assert.equal(whatFailed(new TypeError('Load failed'), fallback), messages.settings__noAnswer)
})
void test('saving keeps what was typed after the save was sent', () => {
  const sent = { places: 'Oslo', keywords: 'design' }
  assert.equal(unsent(sent, sent), undefined)
  assert.deepEqual(unsent({ ...sent, places: 'Oslo\nBergen' }, sent), { places: 'Oslo\nBergen' })
  assert.equal(unsent(undefined, sent), undefined)
})
