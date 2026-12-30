import test from 'node:test'
import assert from 'node:assert/strict'
import { QueryClient } from '@tanstack/react-query'
import { openingPair, postingSide, withPosting } from '../src/lib/comparison'
import { followEvery, outdated, reloadRequirements } from '../src/lib/extraction'

void test('a job opens beside its posting until the person chooses another layout', () => {
  const beside = (right: string) => ({ left: 'posting', right, mode: 'both' })
  for (const mode of ['both', 'left', 'right'] as const) {
    assert.deepEqual(openingPair({ left: 'posting', right: 'eu', mode }, 'default'), beside('eu'))
    assert.deepEqual(openingPair({ left: 'us', right: 'posting', mode }, 'default'), beside('us'))
  }
  const drafts = { left: 'us', right: 'eu', mode: 'left' } as const
  assert.deepEqual(openingPair(drafts, 'default'), beside('us'))
  const main = { left: 'eu', right: 'eu-main', mode: 'both' } as const
  assert.deepEqual(openingPair(main, 'default'), beside('eu'))
  assert.deepEqual(openingPair(main, 'both'), main)
  const closed = { left: 'posting', right: 'eu', mode: 'both' } as const
  assert.deepEqual(openingPair(closed, 'right'), { ...closed, mode: 'right' })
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
