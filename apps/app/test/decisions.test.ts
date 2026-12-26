import assert from 'node:assert/strict'
import test from 'node:test'
import { decided, decisionsOf } from '../src/plate/decisions'

const proposals = [{ field: 't2' }, { field: 't3' }, { field: 't5' }]
const all = ['t2', 't3', 't5']

void test('one click and accept-all send different payloads', () => {
  const one = decided(['t2'], true, proposals, new Set(['t2']), [])
  assert.deepEqual(decisionsOf(proposals, all, { pending: ['t3', 't5'], decided: one }, 'run'), [
    {
      action: 'accept',
      batch: 1,
      opened: true,
      reason: undefined,
      field: 't2',
      run: 'run',
      reopen: false,
    },
  ])
  const bulk = decided([...all, 'own-edit'], true, proposals, new Set(), [])
  const sent = decisionsOf(proposals, all, { pending: [], decided: bulk }, 'run')
  assert.deepEqual(
    sent.map((d) => [d.field, d.batch, d.opened]),
    [
      ['t2', 3, false],
      ['t3', 3, false],
      ['t5', 3, false],
    ],
    'the person’s own tracked change is not counted as a suggestion',
  )
})

void test('a reason goes with a reject only, and skipping it still rejects', () => {
  const threads = [{ id: 't2', reason: 'untrue' as const }]
  assert.equal(decided(['t2'], false, proposals, new Set(), threads).t2.reason, 'untrue')
  assert.equal(decided(['t2'], true, proposals, new Set(), threads).t2.reason, undefined)
  const skipped = decided(['t3'], false, proposals, new Set(), threads).t3
  assert.deepEqual([skipped.action, skipped.reason], ['reject', undefined])
})

void test('an undo sends only that the suggestion is open again', () => {
  const clicks = decided(['t2'], false, proposals, new Set(), [])
  assert.deepEqual(decisionsOf(proposals, ['t3', 't5'], { pending: all, decided: clicks }, 'run'), [
    { field: 't2', run: 'run', reopen: true },
  ])
})
