import test from 'node:test'
import assert from 'node:assert/strict'
import { initialMode, postingSide, withPosting } from '../src/lib/comparison'

void test('existing layouts open on the document even with a swapped or posting-only view', () => {
  for (const mode of ['both', 'left', 'right'] as const) {
    assert.equal(initialMode({ left: 'posting', right: 'eu', mode }), 'right')
    assert.equal(initialMode({ left: 'us', right: 'posting', mode }), 'left')
    assert.equal(initialMode({ left: 'us', right: 'eu', mode }), mode)
  }
})

void test('showing the posting keeps the active draft and leaves the original selection intact', () => {
  const pair = { left: 'eu', right: 'eu-main', mode: 'both' } as const
  assert.deepEqual(withPosting(pair), { left: 'eu', right: 'posting', mode: 'both' })
  assert.equal(postingSide(pair), undefined)
  assert.deepEqual(withPosting({ ...pair, mode: 'right' }), {
    left: 'posting',
    right: 'eu-main',
    mode: 'both',
  })
  assert.deepEqual(withPosting({ left: 'posting', right: 'us', mode: 'right' }), {
    left: 'posting',
    right: 'us',
    mode: 'both',
  })
})
