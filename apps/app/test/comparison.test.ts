import test from 'node:test'
import assert from 'node:assert/strict'
import { QueryClient } from '@tanstack/react-query'
import { openingPair, postingSide, shownOf, withDocument, withPosting } from '../src/lib/comparison'
import { followEvery, outdated, reloadRequirements } from '../src/lib/extraction'

void test('a job opens in the view that holds for all, beside its posting at first', () => {
  const both = { shown: 'both', side: 'left' } as const
  const beside = (right: string) => ({ left: 'posting', right, mode: 'both' })
  for (const mode of ['both', 'left', 'right'] as const) {
    assert.deepEqual(openingPair({ left: 'posting', right: 'eu', mode }, both, false), beside('eu'))
    assert.deepEqual(openingPair({ left: 'us', right: 'posting', mode }, both, false), beside('us'))
  }
  const drafts = { left: 'us', right: 'eu', mode: 'left' } as const
  assert.deepEqual(openingPair(drafts, both, false), beside('us'))
  const main = { left: 'eu', right: 'eu-main', mode: 'both' } as const
  assert.deepEqual(openingPair(main, both, false), beside('eu'))
  // Two résumés that were set side by side belong to the job.
  assert.deepEqual(openingPair(main, { shown: 'document', side: 'right' }, true), main)
  const saved = { left: 'posting', right: 'eu', mode: 'both' } as const
  for (const side of ['left', 'right'] as const)
    for (const shown of ['both', 'document', 'posting'] as const) {
      const pair = openingPair(saved, { shown, side }, false)
      assert.deepEqual([shownOf(pair), postingSide(pair)], [shown, side])
      assert.equal(pair[side === 'left' ? 'right' : 'left'], 'eu')
      const linked = openingPair(saved, withDocument({ shown, side }), false)
      assert.equal(shownOf(linked), shown === 'posting' ? 'both' : shown)
    }
  assert.equal(shownOf(main), undefined)
})

void test('an open page loads the requirements that somebody else had read', async () => {
  const client = new QueryClient()
  const shown = (status: string, sourceHash = 'a', prioritized = true) => ({
    ...{ status, sourceHash, prioritized },
  })
  const view = (state: string, count = 0) => ({
    ...{ state, count, sourceHash: 'a', prioritized: true },
  })
  assert.equal(followEvery(view('none')) > followEvery(view('working')), true)
  assert.equal(outdated(view('working'), shown('not-analyzed')), false)
  assert.equal(outdated(view('done'), shown('not-analyzed')), false)
  assert.equal(outdated(view('done', 3), shown('not-analyzed')), true)
  assert.equal(outdated(view('done', 3), shown('ready')), false)
  assert.equal(outdated(view('done', 3), shown('ready', 'a', false)), true)
  assert.equal(outdated(view('none'), shown('ready', 'b')), true)
  for (const id of ['42', '43']) client.setQueryData(['requirements', id], shown('not-analyzed'))
  await reloadRequirements(client, '42')
  const stale = (id: string) => client.getQueryState(['requirements', id])?.isInvalidated
  assert.deepEqual([stale('42'), stale('43')], [true, false])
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
