import { test } from 'node:test'
import assert from 'node:assert/strict'
import { feed, collectOutcomes, publishReplies } from '../../src/job-applier/inbox.js'
import { appDatabase } from '../lib/fixtures/synthetic.js'
const mailbox = 'test@example.org'
const config = { mailbox, enabled: true, scanIntervalHours: 8 }
const now = Date.now()

void test('workflow notifications survive replay and omit private payloads', async (t) => {
  const db = await appDatabase(t)
  const runs = {
    listRuns: async () => [
      {
        id: 'unique',
        workflow: 'generateReviewedDocument',
        status: 'completed',
        input: { id: 'a', text: 'PRIVATE' },
        updatedAt: new Date(now),
        createdAt: new Date(now),
        wire: {},
      },
    ],
  } as unknown as Parameters<typeof collectOutcomes>[1]
  await collectOutcomes(db, runs, now)
  await collectOutcomes(db, runs, now + 1000)
  const f = await feed(db, { session: 'test' }, config)
  assert.equal(f.events.length, 1)
  assert.equal(f.events[0].jobId, 'a')
  assert.ok(!JSON.stringify(f).includes('PRIVATE'))
})
void test('a failed request is reported once, by its own outcome or as a failed workflow', async (t) => {
  const runs = {
    listRuns: async () => [
      {
        id: 'run',
        workflow: 'dispatchCodex',
        status: 'failed',
        input: { jobId: 'a', requestId: 'request' },
        updatedAt: new Date(now),
        createdAt: new Date(now),
        wire: {},
      },
    ],
  } as unknown as Parameters<typeof collectOutcomes>[1]
  for (const [recorded, summary] of [
    ['request', 'capture · blocked'],
    ['another', 'dispatchCodex · failed'],
    [undefined, 'dispatchCodex · failed'],
  ]) {
    const db = await appDatabase(t)
    if (recorded)
      await db
        .insertInto('jobApplierEvents')
        .values({
          eventKey: 'codex:' + recorded + ':blocked:1',
          jobId: recorded === 'request' ? 'a' : 'b',
          kind: 'capture',
          summary: 'capture · blocked',
          occurredAt: now,
        })
        .execute()
    // Polling again adds nothing.
    for (const later of [0, 1000]) await collectOutcomes(db, runs, now + later)
    const own = (await feed(db, { session: 'test' }, config)).events.filter((e) => e.jobId === 'a')
    assert.deepEqual(
      own.map((e) => e.summary),
      [summary],
    )
  }
})
void test('a failed outreach run is reported once, whether or not it could record its own failure', async (t) => {
  const runs = {
    listRuns: async () => [
      {
        id: 'run',
        workflow: 'linkedinOutreach',
        status: 'failed',
        input: {},
        updatedAt: new Date(now),
        createdAt: new Date(now),
        wire: {},
      },
    ],
  } as unknown as Parameters<typeof collectOutcomes>[1]
  for (const [recorded, expected] of [
    ['run', 'outreach-worker:run'],
    ['another', 'workflow:run:failed'],
  ]) {
    const db = await appDatabase(t)
    await db
      .insertInto('jobApplierEvents')
      .values({
        eventKey: 'outreach-worker:' + recorded,
        jobId: null,
        kind: 'outreachFailure',
        summary: 'outreach · blocked',
        occurredAt: now,
      })
      .execute()
    for (const later of [0, 1000]) await collectOutcomes(db, runs, now + later)
    const keys = await db.selectFrom('jobApplierEvents').select('eventKey').execute()
    const about = keys.map((k) => k.eventKey).filter((k) => /(^|:)run(:|$)/.test(k))
    assert.deepEqual(about, [expected])
  }
})
void test('persisted LinkedIn replies survive missed publication without exposing the message or repeating on replay', async (t) => {
  const db = await appDatabase(t)
  const lead = {
    name: 'Alex',
    id: 'https://www.linkedin.com/in/alex',
    state: 'replied' as const,
    reply: 'PRIVATE',
    mutuals: null,
    connection: 'connected' as const,
    role: 'VP',
    text: 'Hi',
    revision: 'a',
  }
  const boards = { '42': { leads: [lead, { ...lead, state: 'sent' as const, id: 'other' }] } }
  await publishReplies(db, boards)
  await publishReplies(db, boards)
  const { events } = await feed(db, { session: 'lead' }, config)
  assert.equal(events.length, 1)
  assert.equal(events[0].url, lead.id)
  assert.equal(events[0].jobId, '42')
  assert.match(events[0].summary, /Alex/)
  assert.ok(!JSON.stringify(events).includes('PRIVATE'))
})
void test('the tray gets all its news at once, however old the emails are, and dismisses it', async (t) => {
  const db = await appDatabase(t)
  const day = 24 * 3600_000
  const event = (i: number, change = {}) => ({
    ...{ eventKey: 'e' + i, kind: 'rejection', summary: 'News ' + i, occurredAt: now - 3 * day },
    ...change,
  })
  await db
    .insertInto('jobApplierEvents')
    .values([...Array.from({ length: 35 }, (_, i) => event(i, { recordedAt: now - 2 * day }))])
    .execute()
  await db
    .insertInto('jobApplierEvents')
    .values(event(35, { backfill: 1 }))
    .execute()
  for (let i = 36; i < 76; i++) await db.insertInto('jobApplierEvents').values(event(i)).execute()
  const news = async (ack?: number) =>
    (await feed(db, { session: 'tray', ack }, config, false, now - day)).events
  const shown = await news()
  assert.deepEqual(
    shown.map((e) => e.summary),
    Array.from({ length: 40 }, (_, i) => 'News ' + (i + 36)),
  )
  assert.equal(shown[0].occurredAt, now - 3 * day)
  assert.ok(shown[0].recordedAt >= now)
  assert.deepEqual(await news(shown.at(-1)!.sequence), [])
  // Another subscriber still reads in pages, from the oldest.
  const page = (await feed(db, { session: 'lead' }, config)).events
  assert.deepEqual([page.length, page[0].summary], [30, 'News 0'])
})
