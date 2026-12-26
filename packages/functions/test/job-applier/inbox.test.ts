import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createBunSqliteKysely } from '@pikku/kysely-bun-sqlite'
import { sql } from 'kysely'
import type { DB } from '#job-db/schema.gen.js'
import {
  match,
  attribute,
  begin,
  commitMail,
  feed,
  collectOutcomes,
  publishReplies,
  runInboxWorker,
  expireInboxWorker,
} from '../../src/job-applier/inbox.js'
import { MailScan } from '../../src/job-applier/inbox.schemas.js'
const mailbox = 'test@example.org'
const config = { mailbox, enabled: true, scanIntervalHours: 8 }
const now = Date.now()
const event = {
  messageId: '123456789abc',
  threadId: '23456789abcd',
  kind: 'interview' as const,
  summary: 'Interview',
  receivedAt: new Date(now - 30000).toISOString(),
  role: 'Head of Product',
  company: 'Example',
}
const a = {
  jobId: 'a',
  company: 'Example',
  role: 'Head of Product',
  applied: '',
  references: ['12345'],
  contacts: [{ name: 'Person A', id: 'https://www.linkedin.com/in/example' }],
}
const b = { ...a, jobId: 'b', role: 'Senior PM', references: ['23456'] }
void test('two roles, conflicting evidence, repeated contacts and uncertain matches', () => {
  assert.equal(match(event, [a, b], []).jobId, 'a')
  assert.deepEqual(match({ ...event, role: undefined }, [a, b], []), {})
  assert.deepEqual(match({ ...event, review: true }, [a, b], []), {})
  assert.deepEqual(match({ ...event, reference: '23456' }, [a, b], ['a']), {})
  assert.equal(match({ ...event, reference: '23456', role: undefined }, [a, b], []).jobId, 'b')
  const social = { ...event, kind: 'accepted' as const, person: 'Person A' }
  assert.deepEqual(match(social, [a, b], []), {})
  assert.equal(match(social, [a], []).lead, a.contacts[0].id)
  assert.equal(MailScan.safeParse({ mailbox, complete: false, events: [] }).success, false)
})
async function setup() {
  const db = createBunSqliteKysely<DB>({ filename: ':memory:' })
  for (const file of ['0023-inbox.sql', '0028-outreach.sql'])
    for (const statement of readFileSync(
      new URL('../../../../db/sqlite/' + file, import.meta.url),
      'utf8',
    )
      .split(';')
      .filter((p) => p.trim()))
      await sql.raw(statement).execute(db)
  return db
}
void test('overlap, interrupted scan, expired lease, multi-person digest, replay and independent sessions', async (t) => {
  const db = await setup()
  t.after(() => db.destroy())
  const w = await begin(db, mailbox, false, now)
  assert.equal((await begin(db, mailbox, true, now)).id, '')
  assert.deepEqual((await attribute(db, { ...w, events: [] })).events, [])
  await commitMail(db, { ...w, error: 'incomplete', events: [] })
  assert.equal((await feed(db, { session: 'one' }, config)).lastCheck, 0)
  const next = await begin(db, mailbox, true, now)
  assert.equal((await commitMail(db, { ...w, events: [event] })).added, 0)
  const events = ['A', 'B'].map((person) => ({ ...event, kind: 'invitation' as const, person }))
  assert.equal((await commitMail(db, { ...next, events })).added, 2)
  const retry = await begin(db, mailbox, true, now + 1)
  assert.equal(retry.start, now - 3600000)
  assert.equal((await commitMail(db, { ...retry, events })).added, 0)
  const first = await feed(db, { session: 'one' }, config)
  assert.equal(first.events.length, 3)
  assert.equal(first.events[0].kind, 'inboxFailure')
  await feed(db, { session: 'one', ack: first.events[2].sequence }, config)
  assert.equal(
    (await feed(db, { session: 'one', ack: first.events[0].sequence }, config)).events.length,
    0,
  )
  assert.equal((await feed(db, { session: 'two' }, config)).events.length, 3)
})
void test('workflow notifications survive replay and omit private payloads', async (t) => {
  const db = await setup()
  t.after(() => db.destroy())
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
    const db = await setup()
    t.after(() => db.destroy())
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
    const db = await setup()
    t.after(() => db.destroy())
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
void test('an interview updates only the matched application and preserves its other fields', async (t) => {
  const db = await setup()
  t.after(() => db.destroy())
  await sql
    .raw(
      'CREATE TABLE job_applier_applications (job_id TEXT PRIMARY KEY, data_json TEXT, version INTEGER)',
    )
    .execute(db)
  await sql
    .raw('CREATE TABLE job_applier_companies (company_id TEXT PRIMARY KEY, name TEXT)')
    .execute(db)
  await sql
    .raw('CREATE TABLE job_applier_jobs (job_id TEXT PRIMARY KEY, company_id TEXT, title TEXT)')
    .execute(db)
  await sql.raw("INSERT INTO job_applier_companies VALUES ('example','Example')").execute(db)
  await sql
    .raw(
      "INSERT INTO job_applier_jobs VALUES ('88888888888','example','Head of Product'),('99999999999','example','Senior PM')",
    )
    .execute(db)
  const state = {
    completed: [],
    status: 'Applied',
    applied: '2020-01-01',
    selected: false,
    notes: 'kept',
    lead: '',
    profile: '',
    message: '',
    requests: [],
    lastAction: '',
  }
  for (const jobId of ['88888888888', '99999999999'])
    await db
      .insertInto('jobApplierApplications')
      .values({ jobId, dataJson: JSON.stringify(state), version: 1 })
      .execute()
  const win = await begin(db, mailbox, true, now)
  const data = await attribute(db, { ...win, events: [event] })
  await commitMail(db, data)
  const rows = await db.selectFrom('jobApplierApplications').selectAll().orderBy('jobId').execute()
  assert.deepEqual(JSON.parse(rows[0].dataJson), {
    ...state,
    status: 'Interview Requested',
    statusSetAt: Date.parse(event.receivedAt),
  })
  assert.equal(rows[1].version, 1)
})

void test('an application with no applied date is moved and stays unsubmitted', async (t) => {
  const db = await setup()
  t.after(() => db.destroy())
  await sql
    .raw(
      'CREATE TABLE job_applier_applications (job_id TEXT PRIMARY KEY, data_json TEXT, version INTEGER)',
    )
    .execute(db)
  const state = {
    completed: [],
    status: 'New',
    applied: '',
    selected: false,
    notes: '',
    lead: '',
    profile: '',
    message: '',
    requests: [],
    lastAction: '',
  }
  await db
    .insertInto('jobApplierApplications')
    .values({ jobId: 'a', dataJson: JSON.stringify(state), version: 1 })
    .execute()
  const win = await begin(db, mailbox, true, now)
  await commitMail(db, { ...win, events: [{ ...event, jobId: 'a' }] })
  const row = await db.selectFrom('jobApplierApplications').selectAll().executeTakeFirstOrThrow()
  assert.deepEqual(JSON.parse(row.dataJson), {
    ...state,
    status: 'Interview Requested',
    statusSetAt: Date.parse(event.receivedAt),
  })
})

void test('scheduled scans respect the eight-hour default and custom intervals, manual scans bypass the delay', async (t) => {
  const db = await setup()
  t.after(() => db.destroy())
  const hour = 3600000
  const first = await begin(db, mailbox, false, now)
  await commitMail(db, { ...first, events: [] })
  assert.equal((await begin(db, mailbox, false, now + 8 * hour - 1)).id, '')
  const due = await begin(db, mailbox, false, now + 8 * hour)
  assert.ok(due.id)
  await commitMail(db, { ...due, events: [] })
  assert.equal((await begin(db, mailbox, false, now + 9 * hour, 2)).id, '')
  const custom = await begin(db, mailbox, false, now + 10 * hour, 2)
  assert.ok(custom.id)
  await commitMail(db, { ...custom, events: [] })
  assert.ok((await begin(db, mailbox, true, now + 10 * hour + 1)).id)
})

void test('persisted LinkedIn replies survive missed publication without exposing the message or repeating on replay', async (t) => {
  const db = await setup()
  t.after(() => db.destroy())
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

import { collectMail } from '../../src/job-applier/mail-agent.js'

void test('pin the selected Gmail link for profile and every page, deduplicate results and reject wrong profiles before search', async () => {
  const w = { mailbox, start: now - 60000, end: now, id: 'a' }
  const links = [
    { profile_email: 'work@example.org', link_id: 'work' },
    { profile_email: mailbox, link_id: 'personal' },
  ]
  let searches = 0
  const rows = await collectMail(w, links, async (tool, args) => {
    assert.equal(args.link_id, 'personal')
    if (tool === 'gmail.get_profile') return { email: mailbox }
    searches++
    return {
      emails: [{ id: event.messageId, thread_id: event.threadId, email_ts: event.receivedAt }],
      next_page_token: args.next_page_token ? null : 'more',
    }
  })
  assert.equal(searches, 4)
  assert.equal(rows.length, 1)
  await assert.rejects(
    collectMail(w, links, async (tool) => {
      assert.equal(tool, 'gmail.get_profile')
      return { email: 'work@example.org' }
    }),
    /mailbox/,
  )
  await assert.rejects(
    collectMail(w, [...links, ...links], async () => assert.fail()),
    /mailbox/,
  )
})
void test('second timeout emits one failure and stops, no response fails, empty successful retry advances cursor', async (t) => {
  const db = await setup()
  t.after(() => db.destroy())
  let calls = 0
  const scan = async () => {
    calls++
    throw Error('timeout')
  }
  const attempt = async (fn: Parameters<typeof runInboxWorker>[2]) => {
    const w = await begin(db, mailbox, true, Date.now())
    await commitMail(db, await runInboxWorker(db, { ...w, events: [] }, fn))
    return feed(db, { session: 'lead' }, config)
  }
  const failed = await attempt(scan)
  assert.equal(calls, 2)
  assert.equal(failed.lastCheck, 0)
  assert.deepEqual(
    failed.events.map((e) => e.kind),
    ['inboxWarning', 'inboxFailure'],
  )
  assert.match(failed.events[1].summary, /two timeouts/)
  const empty = await attempt(async () => {
    throw Error('response')
  })
  assert.equal(empty.error, 'response')
  assert.equal(empty.lastCheck, 0)
  const recovered = await attempt(async () => (calls === 2 ? scan() : []))
  assert.equal(recovered.error, null)
  assert.ok(recovered.lastCheck > 0)
})

void test('Gmail outages retry once, fail visibly and preserve the successful checkpoint', async (t) => {
  const db = await setup()
  t.after(() => db.destroy())
  const first = await begin(db, mailbox, true)
  await commitMail(db, { ...first, events: [] })
  for (const reason of ['connector', 'response', 'mailbox', 'unavailable']) {
    const w = await begin(db, mailbox, true)
    let calls = 0
    const result = await runInboxWorker(db, { ...w, events: [] }, async () => {
      calls++
      throw Error(reason)
    })
    await commitMail(db, result)
    const f = await feed(db, { session: 'outages' }, config)
    assert.equal(calls, reason === 'mailbox' ? 1 : 2)
    assert.equal(f.lastCheck, first.end)
    assert.equal(f.events.at(-1)?.kind, 'inboxFailure')
    assert.equal(f.busy, false)
  }
})
void test('a scan stopped by a tool use is not retried', async (t) => {
  const db = await setup()
  t.after(() => db.destroy())
  const w = await begin(db, mailbox, true)
  let calls = 0
  const result = await runInboxWorker(db, { ...w, events: [] }, async () => {
    calls++
    throw Error('tool')
  })
  assert.equal(calls, 1)
  assert.equal(result.error, 'incomplete')
  await commitMail(db, result)
  const f = await feed(db, { session: 'tool' }, config)
  assert.deepEqual(
    f.events.map((e) => e.kind),
    ['inboxFailure'],
  )
})
void test('a disappeared worker produces one timeout even after repeated scheduler ticks and cannot commit late', async (t) => {
  const db = await setup()
  t.after(() => db.destroy())
  const w = await begin(db, mailbox, true)
  await expireInboxWorker(db, mailbox, w.end + 900000)
  await expireInboxWorker(db, mailbox, w.end + 900001)
  await commitMail(db, { ...w, events: [] })
  const f = await feed(db, { session: 'expired' }, config)
  assert.equal(f.lastCheck, 0)
  assert.equal(f.error, 'timeout')
  assert.equal(f.events.length, 1)
  assert.equal(f.busy, false)
})
