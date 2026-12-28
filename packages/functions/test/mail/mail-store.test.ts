import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { sql } from 'kysely'
import { fileMail, saveMail } from '../../src/mail/mail-store.js'
import { MailItem } from '../../src/mail/mail.schemas.js'
import { feed } from '../../src/job-applier/inbox.js'
import { importJobs, updateTracker } from '../../src/job-applier/tracker.js'
import { localSheetStore } from '../../src/job-applier/local-sheet-store.js'
import { jobApplierPaths, writeJson } from '../../src/job-applier/storage.js'
import { addApplication, applicationState } from '../lib/fixtures/areas/applications.js'
import { mailItem } from '../lib/fixtures/areas/mail.js'
import {
  appDatabase,
  applyMigrations,
  migratedFile,
  migrationsBefore,
  openDatabase,
  scratchFile,
} from '../lib/fixtures/synthetic.js'
import {
  listMailToSettle,
  MailToSettle,
  settleMail,
} from '../../src/functions/mail/mail.function.js'

const mailbox = 'test@example.org'
const day = 86400000
const base = Date.UTC(2020, 0, 1)

const setup = appDatabase
type Db = Awaited<ReturnType<typeof setup>>
const applied = applicationState({ status: 'Applied', applied: '2019-12-01' })
const job = (db: Db, jobId: string, state: Record<string, unknown> = {}) =>
  addApplication(db, jobId, { ...applied, ...state })
async function read(db: Db, jobId: string) {
  const row = await db
    .selectFrom('jobApplierApplications')
    .selectAll()
    .where('jobId', '=', jobId)
    .executeTakeFirstOrThrow()
  return { ...JSON.parse(row.dataJson), version: row.version }
}
let serial = 0
const mail = (change: Partial<MailItem> = {}) => {
  serial++
  return mailItem('m' + serial, {
    ...{ threadId: 't' + serial, sentAt: base + serial, jobId: '1', state: 'filed' },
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

void test('mail sent days ago is news when it is read now, unless the first read of a mailbox found it', async (t) => {
  const db = await setup(t)
  await job(db, '1')
  const now = Date.now()
  const late = (['rejection', 'interview_requested', 'interview_cancelled'] as const).map((kind) =>
    mail({ kind, sentAt: now - 3 * day }),
  )
  await saveMail(db, mailbox, [mail({ kind: 'rejection', sentAt: now - 60_000 })], {
    backfill: true,
  })
  await saveMail(db, mailbox, late)
  const config = { mailbox, enabled: true, scanIntervalHours: 8 }
  const news = await feed(db, { session: 'tray' }, config, false, now - day)
  assert.deepEqual(
    news.events.map((e) => [e.kind, e.occurredAt]),
    late.map((e) => [e.kind, e.sentAt]),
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
  assert.deepEqual(await read(db, '1'), { ...applied, version: 1 })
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

void test('a late older message counts in its place whichever is saved first', async (t) => {
  const cases = [
    { later: 'interview_requested', earlier: 'interview_scheduled', ends: 'Interview Scheduled' },
    { later: 'interview_requested', earlier: 'rejection', ends: 'Rejected' },
  ] as const
  for (const { later, earlier, ends } of cases)
    for (const olderFirst of [false, true]) {
      const db = await setup(t)
      await job(db, '1')
      const items = [
        mail({ kind: later, sentAt: base + 20 }),
        mail({ kind: earlier, sentAt: base + 10 }),
      ]
      if (olderFirst) items.reverse()
      for (const item of items) await saveMail(db, mailbox, [item])
      const state = await read(db, '1')
      assert.equal(state.status, ends, JSON.stringify({ later, earlier, olderFirst }))
      assert.equal(state.statusSetAt, base + 10)
      assert.deepEqual(state.baseline, { status: 'Applied' })
    }
})

void test('moving or dismissing a message undoes the status it gave', async (t) => {
  const db = await setup(t)
  await job(db, '1')
  await job(db, '2')
  const item = mail({ kind: 'rejection' })
  await saveMail(db, mailbox, [item])
  assert.equal((await read(db, '1')).status, 'Rejected')
  await fileMail(db, { mailbox, messageId: item.messageId, jobId: '2' })
  assert.equal((await read(db, '1')).status, 'Applied')
  assert.equal((await read(db, '1')).statusSetAt, undefined)
  assert.equal((await read(db, '2')).status, 'Rejected')
  await fileMail(db, { mailbox, messageId: item.messageId, jobId: null })
  assert.equal((await read(db, '2')).status, 'Applied')
  assert.deepEqual(
    (await events(db)).map((e) => e.jobId),
    [null],
  )
})

void test('a status the person set beats older mail and survives a move', async (t) => {
  const db = await setup(t)
  const decided = { status: 'Interview Complete', statusSetAt: base + 10 }
  await job(db, '1', { ...decided, baseline: { status: decided.status, at: base + 10 } })
  await job(db, '2')
  const old = mail({ kind: 'rejection', sentAt: base + 5 })
  const newer = mail({ kind: 'offer', sentAt: base + 20 })
  await saveMail(db, mailbox, [old, newer])
  assert.equal((await read(db, '1')).status, 'Offer')
  await fileMail(db, { mailbox, messageId: newer.messageId, jobId: '2' })
  assert.equal((await read(db, '1')).status, 'Interview Complete')
  assert.equal((await read(db, '1')).statusSetAt, base + 10)
})

void test('one recruiter thread about two roles is decided message by message', async (t) => {
  const db = await setup(t)
  await job(db, '1')
  await job(db, '2')
  const first = mail({ threadId: 'thread', state: 'review', jobId: null, sentAt: base + 1 })
  const waiting = mail({ threadId: 'thread', state: 'review', jobId: null, sentAt: base + 2 })
  await saveMail(db, mailbox, [first, waiting])
  await fileMail(db, { mailbox, messageId: first.messageId, jobId: '1' })
  assert.equal((await stored(db))[1].state, 'review')

  const rejection = mail({ threadId: 'thread', jobId: '2', kind: 'rejection', sentAt: base + 3 })
  await saveMail(db, mailbox, [rejection])
  assert.equal((await read(db, '1')).status, 'Interview Requested')
  assert.equal((await read(db, '2')).status, 'Rejected')

  // A later scan never changes what the person filed.
  await saveMail(db, mailbox, [{ ...first, state: 'dismissed', jobId: null }])
  assert.deepEqual(
    (await stored(db)).map((r) => [r.jobId, r.state, r.filedBy]),
    [
      ['1', 'filed', 'person'],
      [null, 'review', null],
      ['2', 'filed', 'app'],
    ],
  )
})

void test('an item in review names no job in the feed until it is filed', async (t) => {
  const db = await setup(t)
  await job(db, '1')
  const review = mail({ state: 'review', jobId: '1' })
  const dismissed = mail({ state: 'dismissed', jobId: null })
  await saveMail(db, mailbox, [review, dismissed])
  assert.deepEqual(
    (await events(db)).map((e) => e.jobId),
    [null],
  )
  await fileMail(db, { mailbox, messageId: review.messageId, jobId: '1' })
  await fileMail(db, { mailbox, messageId: dismissed.messageId, jobId: '1' })
  assert.deepEqual(
    (await events(db)).map((e) => [e.messageId, e.jobId, e.occurredAt, e.kind]),
    [
      [review.messageId, '1', review.sentAt, review.kind],
      [dismissed.messageId, '1', dismissed.sentAt, dismissed.kind],
    ],
  )
})

void test('unknown messages and applications are refused and nothing changes', async (t) => {
  const db = await setup(t)
  await job(db, '1')
  const item = mail({ state: 'review', jobId: null })
  await saveMail(db, mailbox, [item])
  await assert.rejects(fileMail(db, { mailbox, messageId: 'missing', jobId: '1' }), {
    name: 'NotFoundError',
  })
  await assert.rejects(fileMail(db, { mailbox, messageId: item.messageId, jobId: '999' }), {
    name: 'NotFoundError',
  })
  await assert.rejects(saveMail(db, mailbox, [mail(), mail({ jobId: '999' })]), {
    name: 'NotFoundError',
  })
  await assert.rejects(saveMail(db, mailbox, [mail({ jobId: null })]))
  assert.deepEqual(
    (await stored(db)).map((r) => [r.jobId, r.state]),
    [[null, 'review']],
  )
  assert.equal(
    MailItem.safeParse({ ...item, candidates: ['1', '2', '3', '4', '5', '6'] }).success,
    false,
  )
})

void test("the caller's transaction takes the mail with it", async (t) => {
  const db = await setup(t)
  await job(db, '1')
  await assert.rejects(
    db.transaction().execute(async (tx) => {
      assert.deepEqual(await saveMail(tx, mailbox, [mail()]), { added: 1, statuses: 1 })
      throw new Error('checkpoint failed')
    }),
    /checkpoint failed/,
  )
  assert.equal((await stored(db)).length, 0)
  assert.equal((await events(db)).length, 0)
  assert.equal((await read(db, '1')).status, 'Applied')
  await db.transaction().execute((tx) => saveMail(tx, mailbox, [mail()]))
  assert.equal((await read(db, '1')).status, 'Interview Requested')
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
      "CREATE TRIGGER fail BEFORE UPDATE ON job_applier_applications BEGIN SELECT RAISE(ABORT, 'stop'); END",
    )
    .execute(db)
  await assert.rejects(saveMail(db, mailbox, [mail()]), /stop/)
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
  const file = scratchFile('.db')
  await migratedFile(file, migrationsBefore('0024'))
  const db = openDatabase(file)
  t.after(() => db.destroy())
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
  await db
    .insertInto('jobApplierEvents')
    .values({ sequence: 7, eventKey: 'old', kind: 'offer', summary: 'Old', occurredAt: base })
    .execute()
  const before = Date.now()
  await applyMigrations(file)
  const rows = await db.selectFrom('jobApplierApplications').selectAll().orderBy('jobId').execute()
  const migrated = await read(db, '1')
  assert.ok(migrated.statusSetAt >= before - 1000 && migrated.statusSetAt <= Date.now())
  assert.deepEqual(migrated, {
    ...applied,
    status: 'Interviewing',
    statusSetAt: migrated.statusSetAt,
    baseline: { status: 'Interviewing', at: migrated.statusSetAt },
    version: 1,
  })
  assert.equal((await read(db, '2')).statusSetAt, base)
  assert.deepEqual((await read(db, '2')).baseline, { status: 'Offer', at: base })
  assert.deepEqual((await read(db, '3')).baseline, { status: 'Applied' })
  assert.deepEqual((await read(db, '4')).baseline, { status: 'New' })
  assert.equal((await read(db, '3')).statusSetAt, undefined)
  assert.equal((await read(db, '4')).statusSetAt, undefined)
  assert.deepEqual(
    rows.slice(4).map((r) => r.dataJson),
    ['not json', '', '{}', '[]'],
  )
  assert.equal((await db.selectFrom('jobApplierInbox').selectAll().execute())[0].cursorMs, base)
  // An update from before stays as old as it is, so none of them becomes news again.
  const [old] = await events(db)
  assert.deepEqual([old.sequence, old.recordedAt, old.backfill], [7, base, 0])

  await saveMail(db, mailbox, [mail({ kind: 'rejection', sentAt: before - day })])
  assert.equal((await read(db, '1')).status, 'Interviewing')
  await saveMail(db, mailbox, [mail({ kind: 'rejection', sentAt: Date.now() + day })])
  assert.equal((await read(db, '1')).status, 'Rejected')
})

const posting = {
  company: 'Example',
  title: 'Head of Product',
  url: 'https://linkedin.com/jobs/view/1/',
  versions: [],
}
function workspace(t: TestContext, ids: string[]) {
  const paths = jobApplierPaths(mkdtempSync(join(tmpdir(), 'mail-receipt-')))
  t.after(() => rmSync(paths.root, { recursive: true, force: true }))
  writeJson(
    join(paths.opportunities, 'jobs.json'),
    Object.fromEntries(ids.map((id) => [id, posting])),
  )
  return paths
}
const confirm = (paths: ReturnType<typeof jobApplierPaths>, id: string) =>
  writeJson(join(paths.local, 'applications', id, 'target.json'), {
    submitted: { confirmed: '2020-01-02T10:00:00.000Z' },
  })

void test('a confirmed receipt sets Applied unless the row has gone further', async (t) => {
  const db = await setup(t)
  const kept = [
    'Interview Requested',
    'Interview Scheduled',
    'Interview Complete',
    'Interviewing',
    'Offer',
    'Negotiating',
    'Rejected',
    'Closed',
  ]
  const before = [...kept, 'New', 'In review', 'Preparing', 'Untracked']
  const ids = before.map((_, i) => String(i + 1))
  const paths = workspace(t, ids)
  await importJobs(db, paths)
  for (const [i, status] of before.entries()) {
    const { version: _version, ...state } = await read(db, ids[i])
    await db
      .updateTable('jobApplierApplications')
      .set({ dataJson: JSON.stringify({ ...state, status, baseline: { status } }) })
      .where('jobId', '=', ids[i])
      .execute()
    confirm(paths, ids[i])
  }
  await importJobs(db, paths)
  for (const [i, status] of before.entries()) {
    const state = await read(db, ids[i])
    const expected = kept.includes(status) ? status : 'Applied'
    assert.equal(state.applied, '2020-01-02', status)
    assert.equal(state.status, expected, status)
    assert.deepEqual(state.baseline, { status: expected }, status)
  }
})

void test('a receipt and a recruiter end the same whichever is seen first', async (t) => {
  for (const receiptFirst of [false, true]) {
    const db = await setup(t)
    const paths = workspace(t, ['1'])
    await importJobs(db, paths)
    const item = mail({ sentAt: base })
    if (!receiptFirst) await saveMail(db, mailbox, [item])
    confirm(paths, '1')
    await importJobs(db, paths)
    if (receiptFirst) await saveMail(db, mailbox, [item])
    const state = await read(db, '1')
    assert.equal(state.status, 'Interview Requested', String(receiptFirst))
    assert.equal(state.applied, '2020-01-02')
    await fileMail(db, { mailbox, messageId: item.messageId, jobId: null })
    assert.equal((await read(db, '1')).status, 'Applied', String(receiptFirst))
  }
})

void test('a row imported after the migration gets a baseline', async (t) => {
  const db = await setup(t)
  const paths = workspace(t, [])
  const row = Array<string>(25).fill('')
  const rows = ['Interviewing', 'New'].map((status, i) => {
    const cells = [...row]
    cells[0] = 'Head of Product'
    cells[1] = 'Example'
    cells[3] = status
    cells[17] = String(i + 1)
    return cells
  })
  await db
    .insertInto('jobApplierWorkbook')
    .values({
      name: 'Opportunities',
      gridJson: JSON.stringify({ name: 'Opportunities', display: [row, ...rows], values: [] }),
      importedAt: '2020-01-01',
    })
    .execute()
  const before = Date.now()
  await importJobs(db, paths)
  const late = await read(db, '1')
  assert.ok(late.statusSetAt >= before)
  assert.deepEqual(late.baseline, { status: 'Interviewing', at: late.statusSetAt })
  assert.deepEqual((await read(db, '2')).baseline, { status: 'New' })
})

async function tracked(t: TestContext, state: Record<string, unknown>) {
  const db = await setup(t)
  const paths = workspace(t, ['1'])
  await importJobs(db, paths)
  const { version: _version, ...imported } = await read(db, '1')
  await db
    .updateTable('jobApplierApplications')
    .set({ dataJson: JSON.stringify({ ...imported, ...state }) })
    .where('jobId', '=', '1')
    .execute()
  const store = localSheetStore(db, undefined, paths)
  const change = async (input: Omit<Parameters<typeof updateTracker>[2], 'jobId' | 'version'>) =>
    updateTracker(
      db,
      store,
      { jobId: '1', version: (await read(db, '1')).version, ...input },
      paths,
    )
  return { db, paths, change }
}

void test('one pick of Applied is the decision, whatever the row said', async (t) => {
  for (const status of ['New', 'Rejected', 'Closed', 'Interview Requested']) {
    const { db, change } = await tracked(t, { status, baseline: { status } })
    const before = Date.now()
    const picked = await change({ patch: { status: 'Applied' } })
    assert.equal(picked.status, 'Applied', status)
    assert.ok(picked.statusSetAt! >= before, status)
    assert.deepEqual(picked.baseline, { status: 'Applied', at: picked.statusSetAt }, status)
    assert.match(picked.applied, /^\d{4}-\d{2}-\d{2}$/)
    await saveMail(db, mailbox, [mail({ sentAt: before - day })])
    assert.equal((await read(db, '1')).status, 'Applied', status)
  }
})

void test('an Untracked row ends the same whether the mail or the submission is seen first', async (t) => {
  const ready = 'Ready to submit – form complete'
  for (const via of ['receipt', 'button'] as const)
    for (const mailFirst of [true, false]) {
      const label = JSON.stringify({ via, mailFirst })
      const { db, paths, change } = await tracked(t, {
        status: 'Untracked',
        baseline: { status: 'Untracked' },
        lastAction: ready,
      })
      const item = mail({ sentAt: base })
      if (mailFirst) await saveMail(db, mailbox, [item])
      if (via === 'receipt') {
        confirm(paths, '1')
        await importJobs(db, paths)
      } else {
        const saved = await change({ confirmSubmission: true })
        assert.equal(saved.version, (await read(db, '1')).version, label)
        assert.equal(saved.status, mailFirst ? 'Interview Requested' : 'Applied', label)
        const noted = await updateTracker(
          db,
          localSheetStore(db, undefined, paths),
          { jobId: '1', version: saved.version, patch: { notes: 'next edit' } },
          paths,
        )
        assert.equal(noted.status, saved.status, label)
      }
      if (!mailFirst) await saveMail(db, mailbox, [item])
      assert.equal((await read(db, '1')).status, 'Interview Requested', label)
    }
})

void test('a rejection from before the application was sent does not reject it', async (t) => {
  const applied = Date.parse('2020-01-02T10:00:00.000Z')
  for (const mailFirst of [true, false]) {
    const db = await setup(t)
    const paths = workspace(t, ['1'])
    await importJobs(db, paths)
    const early = mail({ kind: 'rejection', sentAt: applied - 3 * day })
    if (mailFirst) await saveMail(db, mailbox, [early])
    confirm(paths, '1')
    await importJobs(db, paths)
    if (!mailFirst) await saveMail(db, mailbox, [early])
    assert.equal((await read(db, '1')).status, 'Applied', String(mailFirst))
    // Only the day is known, so a rejection from that day still counts.
    await saveMail(db, mailbox, [mail({ kind: 'rejection', sentAt: applied - 9 * 3600000 })])
    assert.equal((await read(db, '1')).status, 'Rejected', String(mailFirst))
  }
  const db = await setup(t)
  await job(db, '1', { applied: '2020-01-02T10:00:00.000Z' })
  await job(db, '2', { applied: '2020-01-02' })
  await saveMail(db, mailbox, [
    mail({ kind: 'rejection', sentAt: applied - 3600000 }),
    mail({ jobId: '2', sentAt: applied - 3 * day }),
  ])
  assert.equal((await read(db, '1')).status, 'Applied')
  // Interview requests from before the submission still count.
  assert.equal((await read(db, '2')).status, 'Interview Requested')
  await saveMail(db, mailbox, [mail({ kind: 'rejection', sentAt: applied + 3600000 })])
  assert.equal((await read(db, '1')).status, 'Rejected')
})

const waiting = (messageId: string, sentAt: number, change: Partial<MailItem> = {}) =>
  mailItem(messageId, { sentAt: Date.UTC(2020, 0, sentAt), ...change })

void test('the person accepts, re-files or dismisses waiting mail, and a settled one stays settled', async (t) => {
  const db = await appDatabase(t)
  const services = { kysely: db } as never
  const wire = {} as never
  const waitingMail = async () =>
    MailToSettle.parse(await listMailToSettle.func(services, {}, wire)).mail
  const list = async () => (await waitingMail()).map((each) => each.messageId)
  const settle = (messageId: string, jobId: string | null) =>
    settleMail.func(services, { messageId, jobId }, wire)
  const row = (messageId: string) =>
    db
      .selectFrom('jobApplierMail')
      .select(['jobId', 'state', 'filedBy'])
      .where('messageId', '=', messageId)
      .executeTakeFirstOrThrow()
  const status = async (jobId: string) =>
    JSON.parse(
      (
        await db
          .selectFrom('jobApplierApplications')
          .select('dataJson')
          .where('jobId', '=', jobId)
          .executeTakeFirstOrThrow()
      ).dataJson,
    ).status

  for (const jobId of ['1', '2'])
    await addApplication(db, jobId, { status: 'Applied', applied: '2019-12-01' })
  await saveMail(db, mailbox, [
    waiting('accept', 3, { jobId: '1', candidates: ['1', '2'] }),
    waiting('refile', 1, { candidates: ['2'], movesForward: 'yes' }),
    waiting('dismiss', 2),
    waiting('filed', 4, { state: 'filed', jobId: '2', kind: 'receipt' }),
  ])
  await saveMail(db, 'other@example.org', [waiting('elsewhere', 5)])

  // Without a mailbox nothing is listed and nothing can be settled.
  assert.deepEqual(await list(), [])
  await assert.rejects(settle('accept', '1'), { name: 'NotFoundError' })
  writeJson(join(jobApplierPaths().local, 'inbox-settings.json'), { mailbox })

  // Mail that moves an application forward leads, then the newest. Filed mail and other
  // mailboxes stay out.
  const mail = await waitingMail()
  assert.deepEqual(
    mail.map((each) => [each.messageId, each.suggested]),
    [
      ['refile', ['2']],
      ['accept', ['1', '2']],
      ['dismiss', []],
    ],
  )
  assert.ok(mail[0].url.endsWith('#all/refile'))

  assert.deepEqual(await settle('accept', '1'), { settled: 'filed' })
  assert.deepEqual(await row('accept'), { jobId: '1', state: 'filed', filedBy: 'person' })
  assert.equal(await status('1'), 'Interview Requested')

  // An application the assistant did not suggest.
  assert.deepEqual(await settle('refile', '1'), { settled: 'filed' })
  assert.equal((await row('refile')).jobId, '1')

  assert.deepEqual(await settle('dismiss', null), { settled: 'dismissed' })
  assert.deepEqual(await row('dismiss'), { jobId: null, state: 'dismissed', filedBy: 'person' })

  // A second answer, as from a stale window, changes nothing.
  assert.deepEqual(await settle('accept', '2'), { settled: 'already' })
  assert.deepEqual(await settle('dismiss', '2'), { settled: 'already' })
  assert.equal((await row('accept')).jobId, '1')
  assert.equal((await row('dismiss')).state, 'dismissed')

  await assert.rejects(settle('elsewhere', '1'), { name: 'NotFoundError' })
  assert.equal((await row('elsewhere')).state, 'review')
  assert.deepEqual(await list(), [])
})
