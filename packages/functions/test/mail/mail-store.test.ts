import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createBunSqliteKysely } from '@pikku/kysely-bun-sqlite'
import { sql } from 'kysely'
import type { DB } from '#job-db/schema.gen.js'
import { fileMail, saveMail } from '../../src/mail/mail-store.js'
import { MailItem } from '../../src/mail/mail.schemas.js'
import { importJobs } from '../../src/job-applier/tracker.js'
import { jobApplierPaths, writeJson } from '../../src/job-applier/storage.js'

const mailbox = 'test@example.org'
const migrations = new URL('../../../../db/sqlite/', import.meta.url)
const day = 86400000
const base = Date.UTC(2020, 0, 1)

async function migrate(db: ReturnType<typeof createBunSqliteKysely<DB>>, from: string, to: string) {
  for (const file of readdirSync(migrations).sort()) {
    if (file < from || file >= to) continue
    for (const statement of readFileSync(new URL(file, migrations), 'utf8')
      .split(';')
      .filter((p) => p.trim()))
      await sql.raw(statement).execute(db)
  }
}
async function setup(t: TestContext, to = '0025') {
  const db = createBunSqliteKysely<DB>({ filename: ':memory:' })
  t.after(() => db.destroy())
  await migrate(db, '0011', to)
  return db
}
type Db = Awaited<ReturnType<typeof setup>>
const required = {
  completed: [],
  status: 'Applied',
  applied: '2019-12-01',
  selected: false,
  notes: '',
  lead: '',
  profile: '',
  message: '',
  requests: [],
  lastAction: '',
}
async function job(db: Db, jobId: string, state: Record<string, unknown> = {}) {
  await db
    .insertInto('jobApplierApplications')
    .values({ jobId, version: 1, dataJson: JSON.stringify({ ...required, ...state }) })
    .execute()
}
async function read(db: Db, jobId: string) {
  const row = await db
    .selectFrom('jobApplierApplications')
    .selectAll()
    .where('jobId', '=', jobId)
    .executeTakeFirstOrThrow()
  return { ...JSON.parse(row.dataJson), version: row.version }
}
let serial = 0
const mail = (change: Partial<MailItem> = {}): MailItem => {
  serial++
  return MailItem.parse({
    messageId: 'm' + serial,
    threadId: 't' + serial,
    direction: 'received',
    sentAt: base + serial,
    sender: 'Recruiter <recruiter@example.org>',
    subject: 'Synthetic subject',
    kind: 'interview_requested',
    summary: 'Synthetic summary',
    jobId: '1',
    candidates: [],
    state: 'filed',
    movesForward: 'yes',
    ...change,
  })
}
const stored = (db: Db) => db.selectFrom('jobApplierMail').selectAll().orderBy('sentAt').execute()
const events = (db: Db) =>
  db.selectFrom('jobApplierEvents').selectAll().orderBy('sequence').execute()

void test('a stored message is ignored when seen again and each new one reaches the feed once', async (t) => {
  const db = await setup(t)
  await job(db, '1')
  const item = mail({ sentAt: base })
  const review = mail({ state: 'review', jobId: null, candidates: ['1'] })
  const skipped = mail({ state: 'dismissed', jobId: null, kind: 'other' })
  assert.deepEqual(await saveMail(db, mailbox, [item, review, skipped]), { added: 3, statuses: 1 })
  assert.deepEqual(await saveMail(db, mailbox, [{ ...item, kind: 'rejection' }]), {
    added: 0,
    statuses: 0,
  })
  assert.equal((await read(db, '1')).status, 'Interview Requested')
  const rows = await stored(db)
  assert.deepEqual(
    rows.map((r) => [r.kind, r.state, r.filedBy, r.candidatesJson, r.movesForward]),
    [
      ['interview_requested', 'filed', 'app', '[]', 'yes'],
      ['interview_requested', 'review', null, '["1"]', 'yes'],
      ['other', 'dismissed', 'app', '[]', 'yes'],
    ],
  )
  assert.deepEqual(
    (await events(db)).map((e) => [e.messageId, e.jobId, e.kind, e.occurredAt, e.mailbox]),
    [
      [item.messageId, '1', 'interview_requested', item.sentAt, mailbox],
      [review.messageId, null, 'interview_requested', review.sentAt, mailbox],
    ],
  )
})

void test('only the kind of a filed, received message changes a status', async (t) => {
  const db = await setup(t)
  await job(db, '1')
  await saveMail(db, mailbox, [
    mail({ direction: 'sent' }),
    mail({ state: 'review' }),
    mail({ kind: 'message', movesForward: 'yes' }),
    mail({ kind: 'receipt' }),
  ])
  assert.deepEqual(await read(db, '1'), { ...required, version: 1 })
  await saveMail(db, mailbox, [mail({ kind: 'rejection', movesForward: 'yes' })])
  assert.equal((await read(db, '1')).status, 'Rejected')
})

void test('the first scan leaves a newer decision alone', async (t) => {
  const db = await setup(t)
  await job(db, '1', { status: 'Interview Complete', statusSetAt: base + 10 * day })
  await saveMail(db, mailbox, [mail({ sentAt: base })])
  assert.equal((await read(db, '1')).status, 'Interview Complete')
  assert.equal((await stored(db)).length, 1)
})

void test('the order mail arrives in does not change where an application ends up', async (t) => {
  const sequence = () => [
    mail({ sentAt: base + 1, kind: 'interview_requested' }),
    mail({ sentAt: base + 2, kind: 'interview_scheduled' }),
    mail({ sentAt: base + 3, kind: 'interview_cancelled' }),
    mail({ sentAt: base + 4, kind: 'interview_scheduled' }),
  ]
  for (const length of [2, 3, 4])
    for (const newestFirst of [false, true])
      for (const oneByOne of [false, true]) {
        const db = await setup(t)
        await job(db, '1')
        const items = sequence().slice(0, length)
        if (newestFirst) items.reverse()
        if (oneByOne) for (const item of items) await saveMail(db, mailbox, [item])
        else await saveMail(db, mailbox, items)
        const state = await read(db, '1')
        assert.equal(
          state.status,
          length === 3 ? 'Interview Requested' : 'Interview Scheduled',
          JSON.stringify({ length, newestFirst, oneByOne }),
        )
        assert.equal(state.statusSetAt, base + length)
      }
})

void test("a person's filing survives a rescan and moves between jobs", async (t) => {
  const db = await setup(t)
  await job(db, '1')
  await job(db, '2')
  const first = mail({ threadId: 'thread', state: 'review', jobId: null, sentAt: base + 1 })
  const later = mail({ threadId: 'thread', state: 'review', jobId: null, sentAt: base + 2 })
  const earlier = mail({ threadId: 'thread', state: 'review', jobId: null, sentAt: base })
  await saveMail(db, mailbox, [earlier, first, later])
  await fileMail(db, { mailbox, messageId: first.messageId, jobId: '1' })
  assert.deepEqual(
    (await stored(db)).map((r) => [r.jobId, r.state, r.filedBy]),
    [
      [null, 'review', null],
      ['1', 'filed', 'person'],
      ['1', 'filed', 'app'],
    ],
  )
  assert.equal((await read(db, '1')).status, 'Interview Requested')
  await saveMail(db, mailbox, [{ ...first, state: 'dismissed', jobId: null }])
  assert.equal((await stored(db))[1].jobId, '1')

  const next = mail({
    threadId: 'thread',
    jobId: '2',
    kind: 'interview_scheduled',
    sentAt: base + 3,
  })
  await saveMail(db, mailbox, [next])
  assert.equal((await stored(db))[3].jobId, '1')
  assert.equal((await read(db, '1')).status, 'Interview Scheduled')
  assert.equal((await read(db, '2')).status, 'Applied')

  await fileMail(db, { mailbox, messageId: first.messageId, jobId: '2' })
  assert.deepEqual(
    (await stored(db)).map((r) => r.jobId),
    [null, '2', '2', '2'],
  )
  assert.equal((await read(db, '2')).status, 'Interview Scheduled')
  assert.deepEqual(
    (await events(db)).map((e) => e.jobId),
    [null, '2', '2', '2'],
  )

  await fileMail(db, { mailbox, messageId: first.messageId, jobId: null })
  const rows = await stored(db)
  assert.deepEqual([rows[1].jobId, rows[1].state, rows[1].filedBy], [null, 'dismissed', 'person'])
  assert.equal(rows[2].jobId, '2')
})

void test('filing rejects an unknown message or application and changes nothing', async (t) => {
  const db = await setup(t)
  await job(db, '1')
  const item = mail({ state: 'review', jobId: null })
  await saveMail(db, mailbox, [item])
  await assert.rejects(fileMail(db, { mailbox, messageId: 'missing', jobId: '1' }))
  await assert.rejects(fileMail(db, { mailbox, messageId: item.messageId, jobId: '999' }))
  await assert.rejects(saveMail(db, mailbox, [mail({ jobId: null })]))
  assert.deepEqual(
    (await stored(db)).map((r) => [r.jobId, r.state]),
    [[null, 'review']],
  )
})

void test('hidden applications get the mail and keep their status', async (t) => {
  const db = await setup(t)
  await job(db, '1', { hiddenFromTracker: true })
  assert.deepEqual(await saveMail(db, mailbox, [mail()]), { added: 1, statuses: 0 })
  assert.equal((await read(db, '1')).status, 'Applied')
  assert.equal((await stored(db))[0].jobId, '1')
})

void test('a failure halfway leaves nothing behind', async (t) => {
  const db = await setup(t)
  await job(db, '1')
  await sql
    .raw(
      "CREATE TRIGGER fail BEFORE INSERT ON job_applier_events WHEN NEW.summary = 'fail' BEGIN SELECT RAISE(ABORT, 'stop'); END",
    )
    .execute(db)
  await assert.rejects(saveMail(db, mailbox, [mail(), mail({ summary: 'fail' })]))
  assert.equal((await stored(db)).length, 0)
  assert.equal((await events(db)).length, 0)
  assert.equal((await read(db, '1')).status, 'Applied')
})

void test('a recruiter can write before anything is submitted', async (t) => {
  const db = await setup(t)
  await job(db, '1', { status: 'New', applied: '' })
  await saveMail(db, mailbox, [mail()])
  const state = await read(db, '1')
  assert.equal(state.status, 'Interview Requested')
  assert.equal(state.applied, '')
  assert.equal(state.submittedAt, undefined)
})

void test('the migration keeps existing rows and lets later mail move them', async (t) => {
  const db = await setup(t, '0024')
  await job(db, '1', { status: 'Interviewing' })
  await job(db, '2', { status: 'Offer', statusSetAt: base })
  await job(db, '3', { status: 'Applied' })
  await job(db, '4', { status: 'New', applied: '' })
  for (const [jobId, dataJson] of [
    ['5', 'not json'],
    ['6', ''],
    ['7', '{}'],
    ['8', '[]'],
  ])
    await db.insertInto('jobApplierApplications').values({ jobId, dataJson, version: 1 }).execute()
  await db.insertInto('jobApplierInbox').values({ mailbox, cursorMs: base }).execute()
  const before = Date.now()
  await migrate(db, '0024', '0025')
  const rows = await db.selectFrom('jobApplierApplications').selectAll().orderBy('jobId').execute()
  const migrated = await read(db, '1')
  assert.ok(migrated.statusSetAt >= before - 1000 && migrated.statusSetAt <= Date.now())
  assert.deepEqual(migrated, {
    ...required,
    status: 'Interviewing',
    statusSetAt: migrated.statusSetAt,
    version: 1,
  })
  assert.equal((await read(db, '2')).statusSetAt, base)
  assert.equal((await read(db, '3')).statusSetAt, undefined)
  assert.equal((await read(db, '4')).statusSetAt, undefined)
  assert.deepEqual(
    rows.slice(4).map((r) => r.dataJson),
    ['not json', '', '{}', '[]'],
  )
  assert.equal((await db.selectFrom('jobApplierInbox').selectAll().execute())[0].cursorMs, base)

  await saveMail(db, mailbox, [mail({ kind: 'rejection', sentAt: before - day })])
  assert.equal((await read(db, '1')).status, 'Interviewing')
  await saveMail(db, mailbox, [mail({ kind: 'rejection', sentAt: Date.now() + day })])
  assert.equal((await read(db, '1')).status, 'Rejected')
})

void test('a confirmed receipt records the applied date without replacing a later status', async (t) => {
  const db = await setup(t)
  const paths = jobApplierPaths(mkdtempSync(join(tmpdir(), 'mail-receipt-')))
  t.after(() => rmSync(paths.root, { recursive: true, force: true }))
  const posting = {
    company: 'Example',
    title: 'Head of Product',
    url: 'https://linkedin.com/jobs/view/1/',
    versions: [],
  }
  const before = [
    'Interview Requested',
    'Offer',
    'Rejected',
    'Closed',
    'New',
    'In review',
    'Preparing',
  ]
  const ids = before.map((_, i) => String(i + 1))
  writeJson(
    join(paths.opportunities, 'jobs.json'),
    Object.fromEntries(ids.map((id) => [id, posting])),
  )
  await importJobs(db, paths)
  for (const [i, status] of before.entries()) {
    const { version: _version, ...state } = await read(db, ids[i])
    await db
      .updateTable('jobApplierApplications')
      .set({ dataJson: JSON.stringify({ ...state, status }) })
      .where('jobId', '=', ids[i])
      .execute()
    writeJson(join(paths.local, 'applications', ids[i], 'target.json'), {
      submitted: { confirmed: '2020-01-02T10:00:00.000Z' },
    })
  }
  await importJobs(db, paths)
  for (const [i, status] of before.entries()) {
    const state = await read(db, ids[i])
    const moves = i >= 4
    assert.equal(state.applied, '2020-01-02', status)
    assert.equal(state.status, moves ? 'Applied' : status)
    assert.equal(state.statusSetAt, moves ? Date.parse('2020-01-02T10:00:00.000Z') : undefined)
  }
})
