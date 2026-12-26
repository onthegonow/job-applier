import test from 'node:test'
import assert from 'node:assert/strict'
import { change, due, merge, routeOutreach, type Queue } from '../../src/job-applier/outreach.js'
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
  for (const text of ['', '[[name]]', 'a'.repeat(301)]) {
    l.text = text
    assert.throws(approve)
  }
  l.text = 'Hello'
  l.connection = 'pending'
  assert.throws(approve)
  l.connection = 'none'
  l.text = 'a'.repeat(300)
  approve()
  assert.equal(l.state, 'queued')
})
void test('mutuals stay linked by profile through partial checks and explicit removal', () => {
  const { q, l } = setup()
  const person = { id: 'https://www.linkedin.com/in/mutual/', name: 'Morgan', photo: 'cached' }
  const update = (mutuals: number | null, mutualProfiles?: (typeof person)[]) =>
    merge(q.boards['1'], { ...result, leads: [{ ...lead, mutuals, mutualProfiles }] })
  update(1, [person, person, { ...person, id: lead.id }])
  update(null)
  assert.deepEqual(l.mutualProfiles, [person])
  assert.equal(l.mutuals, 1)
  update(0, [])
  assert.deepEqual(l.mutualProfiles, [])
})
void test('Non-connections only release text inside Add a note, never chat', () => {
  const { l, approve } = setup()
  approve()
  const claim = {
    action: 'claim',
    relationship: 'second',
    entry: 'more-connect',
    surface: 'invitation-note',
  } as const
  assert.deepEqual(routeOutreach(l, { ...claim, entry: 'first-degree-chat' }), { stop: true })
  for (const relationship of ['first', 'second', 'third', 'unknown', 'pending'] as const) {
    assert.deepEqual(routeOutreach(l, { ...claim, relationship, surface: 'direct-chat' }), {
      stop: true,
    })
  }
  for (const relationship of ['first', 'pending', 'unknown'] as const)
    assert.deepEqual(routeOutreach(l, { ...claim, relationship }), { stop: true })
  const response = routeOutreach(l, claim)
  assert.equal(response.text, l.text)
  assert.equal(response.sendAllowed, false)
  assert.equal(
    routeOutreach(l, { ...claim, action: 'verify', observedText: l.text }).sendAllowed,
    true,
  )
  assert.deepEqual(routeOutreach(l, claim), { stop: true })
  assert.deepEqual(routeOutreach(l, { ...claim, action: 'sent', surface: 'sent-chat' }), {
    stop: true,
  })
  assert.equal(
    routeOutreach(l, { ...claim, action: 'sent', surface: 'pending-invitation' }).saved,
    true,
  )
  assert.equal(l.connection, 'pending')
  assert.throws(approve)
})
void test('Only a verified first degree chat can use a direct message approval', () => {
  const { l, approve } = setup()
  l.connection = 'connected'
  approve()
  const claim = {
    action: 'claim',
    relationship: 'first',
    entry: 'first-degree-chat',
    surface: 'direct-chat',
  } as const
  for (const relationship of ['second', 'third', 'unknown', 'pending'] as const)
    assert.deepEqual(routeOutreach(l, { ...claim, relationship }), { stop: true })
  assert.deepEqual(routeOutreach(l, { ...claim, surface: 'invitation-note' }), { stop: true })
  const response = routeOutreach(l, claim)
  assert.equal(response.text, l.text)
  assert.equal(response.sendAllowed, false)
  assert.equal(
    routeOutreach(l, { ...claim, action: 'verify', observedText: l.text }).sendAllowed,
    true,
  )
  assert.equal(routeOutreach(l, { ...claim, action: 'sent', surface: 'sent-chat' }).saved, true)
  assert.equal(l.invite, false)
})

void test('Require full exact note readback including offscreen paragraphs before sending', () => {
  const text = '  Hi Alex,  ' + '\n\n' + 'Long body. '.repeat(16) + '\n\nLast line. '
  const claim = {
    action: 'claim',
    relationship: 'third',
    entry: 'more-connect',
    surface: 'invitation-note',
  } as const
  const sent = { ...claim, action: 'sent', surface: 'pending-invitation' } as const
  for (const observedText of [
    undefined,
    text.trim(),
    text.replaceAll('\n\n', '\n'),
    text.slice(0, 120),
    text.replace('  Hi', 'Hi'),
    text + ' ',
    text,
  ]) {
    const { q, l, approve } = setup()
    change(q, { action: 'edit', jobId: '1', id: l.id, revision: l.revision, text }, true)
    approve()
    assert.equal(routeOutreach(l, claim).text, text)
    assert.deepEqual(routeOutreach(l, sent), { stop: true })
    const verify = { ...claim, action: 'verify', observedText } as const
    assert.equal(routeOutreach(l, verify).sendAllowed, observedText === text)
    assert.deepEqual(routeOutreach(l, verify), { stop: true })
    assert.equal(!!routeOutreach(l, sent).saved, observedText === text)
  }
})
