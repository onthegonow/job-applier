import test from 'node:test'
import assert from 'node:assert/strict'
import { change, due, merge, type Queue } from '../../src/job-applier/outreach.js'
const profile = 'https://www.linkedin.com/in/example/'
const lead = {
  id: profile,
  name: 'Alex',
  role: 'Product',
  mutuals: null,
  connection: 'none' as const,
  text: 'Hello',
}
const result = { account: 'https://www.linkedin.com/in/operator/', leads: [lead] }
function setup() {
  const q: Queue = { boards: { '1': { leads: [] }, '2': { leads: [] } }, deadline: 0 }
  for (const b of Object.values(q.boards)) merge(b, result)
  const l = q.boards['1'].leads[0]
  const approve = () =>
    change(q, { action: 'approve', jobId: '1', id: l.id, revision: l.revision, text: l.text }, true)
  return { q, l, approve }
}
void test('Repeat discovery preserves edits and revokes queued approval when recipient details change', () => {
  const { q, l, approve } = setup()
  const b = q.boards['1']
  change(q, { jobId: '1', id: l.id, revision: l.revision, action: 'edit', text: 'My draft' }, true)
  approve()
  assert.equal(due(q), false)
  q.deadline = 0
  assert.equal(due(q), true)
  merge(b, { ...result, leads: [{ ...lead, role: 'Director' }] })
  assert.equal(b.leads.length, 1)
  assert.equal(l.text, 'My draft')
  assert.equal(l.state, 'draft')
  assert.throws(() => merge(b, { ...result, account: profile }))
})
void test('Approval is revision-specific and cannot be duplicated across applications', () => {
  const { q, l, approve } = setup()
  const rev = l.revision
  approve()
  const other = q.boards['2'].leads[0]
  assert.throws(() =>
    change(
      q,
      { action: 'approve', jobId: '2', id: other.id, revision: other.revision, text: other.text },
      true,
    ),
  )
  assert.throws(() =>
    change(q, { action: 'edit', jobId: '1', id: l.id, revision: rev, text: 'stale' }, true),
  )
  change(q, { jobId: '1', action: 'cancel', id: l.id, revision: l.revision }, true)
  assert.equal(l.state, 'draft')
  approve()
  change(q, { jobId: '1', action: 'edit', id: l.id, revision: l.revision, text: 'Updated' }, true)
  assert.equal(l.state, 'draft')
})
void test('Invitation acceptance is distinct from a reply and uncertain delivery never retries', () => {
  const { q, l, approve } = setup()
  l.state = 'uncertain'
  assert.throws(approve)
  l.state = 'sent'
  const connected = { ...lead, connection: 'connected' as const }
  merge(q.boards['1'], { ...result, leads: [connected] })
  assert.equal(l.state, 'sent')
  merge(q.boards['1'], { ...result, leads: [{ ...connected, reply: 'Thanks' }] })
  assert.equal(l.state, 'replied')
  assert.throws(approve)
})
void test('Block oversized notes, pending invitations, placeholders and missing submission', () => {
  const { q, l, approve } = setup()
  assert.throws(() =>
    change(
      q,
      { jobId: '1', action: 'approve', id: l.id, revision: l.revision, text: l.text },
      false,
    ),
  )
  for (const text of ['', '[[name]]', 'a'.repeat(201)]) {
    l.text = text
    assert.throws(approve)
  }
  l.text = 'Hello'
  l.connection = 'pending'
  assert.throws(approve)
})
