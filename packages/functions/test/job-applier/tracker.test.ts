import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createBunSqliteKysely } from '@pikku/kysely-bun-sqlite'
import { sql } from 'kysely'
import type { DB } from '#job-db/schema.gen.js'
import { localSheetStore } from '../../src/job-applier/local-sheet-store.js'
import { jobApplierPaths, writeJson } from '../../src/job-applier/storage.js'
import {
  captureSubmissionForm,
  getSubmissionForm,
  reviseSubmissionAnswer,
} from '../../src/job-applier/forms.js'
import { CaptureInput } from '../../src/functions/forms/forms.schemas.js'
import {
  readTracker,
  readJobBoards,
  updateTracker,
  browserWork,
  coverStatus,
} from '../../src/job-applier/tracker.js'

async function setup() {
  const db = createBunSqliteKysely<DB>({ filename: ':memory:' })
  for (const file of [
    '0011-job-applier-catalog-sync.sql',
    '0012-job-applier-sync-queue.sql',
    '0013-job-applier-tracker.sql',
  ]) {
    const migration = readFileSync(
      new URL('../../../../db/sqlite/' + file, import.meta.url),
      'utf8',
    )
    for (const statement of migration.split(';').filter((p) => p.trim()))
      await sql.raw(statement).execute(db)
  }
  const paths = jobApplierPaths(mkdtempSync(join(tmpdir(), 'tracker-test-')))
  const store = localSheetStore(db, undefined, paths)
  const job = {
    company: 'Example',
    title: 'Head of Product',
    url: 'https://linkedin.com/jobs/view/42/',
    versions: [],
    review: { market: 'Berlin' },
  }
  writeJson(join(paths.opportunities, 'jobs.json'), {
    '42': job,
    '43': { ...job, title: 'Lead PM' },
  })
  const capture = (label: string, kind: string) =>
    captureSubmissionForm(
      store,
      CaptureInput.parse({
        jobId: '42',
        capture: { url: 'https://example.org/apply', fields: [{ label, kind, required: false }] },
      }),
      paths,
    )
  return {
    db,
    store,
    paths,
    capture,
    close: async () => {
      await db.destroy()
      rmSync(paths.root, { recursive: true, force: true })
    },
  }
}

void test('three required steps in any order, with a fourth only when an employer offers a letter', async (t) => {
  const { db, store, paths, capture, close } = await setup()
  t.after(close)
  const jobs = async () => (await readTracker(db, store, paths)).jobs
  const [initial] = await jobs()
  assert.equal(initial.cover, 'unknown')
  assert.equal(initial.total, 3)
  assert.equal(initial.region, 'EU')
  await assert.rejects(
    updateTracker(db, store, { jobId: '42', version: 0, patch: { completed: ['letter'] } }, paths),
    /No cover/,
  )
  const first = await updateTracker(
    db,
    store,
    { jobId: '42', version: 0, patch: { completed: ['outreach'], selected: true } },
    paths,
  )
  assert.equal(first.done, 1)
  await assert.rejects(
    updateTracker(db, store, { jobId: '42', version: 0, patch: { selected: false } }, paths),
    /changed/,
  )
  await capture('Years of experience', 'number')
  const [onePage] = await jobs()
  assert.equal(onePage.cover, 'unavailable')
  const all = await updateTracker(
    db,
    store,
    { jobId: '42', version: 1, patch: { completed: ['outreach', 'resume', 'form'] } },
    paths,
  )
  assert.equal(all.done, all.total)
  await capture('Cover Letter (optional)', 'file')
  await capture('Cover Letter (optional)', 'file')
  const [twoPages, other] = await jobs()
  assert.equal(twoPages.pages, 2)
  assert.equal(twoPages.cover, 'allowed')
  assert.equal(twoPages.total, 4)
  assert.equal(twoPages.done, 3)
  assert.equal(other.done, 0)
  assert.equal(other.total, 3)
  assert.equal(
    coverStatus([{ observedQuestion: 'Motivation letter', kind: 'textarea' }]),
    'allowed',
  )
  assert.equal(
    coverStatus([{ observedQuestion: 'Do not include a cover letter', kind: 'file' }]),
    'unavailable',
  )
  assert.equal(
    coverStatus([{ observedQuestion: 'Did you include a cover letter?', kind: 'radio' }]),
    'unavailable',
  )
  const complete = await updateTracker(
    db,
    store,
    { jobId: '42', version: 2, patch: { completed: [...twoPages.completed, 'letter'] } },
    paths,
  )
  assert.equal(complete.done, 4)
  assert.equal(complete.applied, '')
})
void test('a fill handoff only accepts approved answers for that job and fails closed on edits and completed requests', async (t) => {
  const { db, store, paths, capture, close } = await setup()
  t.after(close)
  const jobId = '42'
  const { formId } = await capture('Years of experience in product management', 'number')
  const { fields } = await getSubmissionForm(store, jobId, formId, paths)
  const meta = { jobId, formId, questionId: fields[0].questionId, scope: 'job' as const }
  const draft = await reviseSubmissionAnswer(store, { ...meta, action: 'save', answer: '7' }, paths)
  const fill = { jobId, version: 0, request: 'fill' as const, formId }
  await assert.rejects(updateTracker(db, store, { ...fill, answerIds: [draft.answerId] }, paths))
  const approved = await reviseSubmissionAnswer(
    store,
    { ...meta, action: 'approve', expectedAnswerId: draft.answerId },
    paths,
  )
  const queued = await updateTracker(db, store, { ...fill, answerIds: [approved.answerId] }, paths)
  const token = queued.requests[0].token
  const work = () => browserWork(db, store, { jobId, token }, paths)
  assert.equal((await work()).answers[0].answer, '7')
  await assert.rejects(browserWork(db, store, { jobId: '43', token }, paths))
  await reviseSubmissionAnswer(
    store,
    { ...meta, action: 'save', expectedAnswerId: approved.answerId, answer: '8' },
    paths,
  )
  await assert.rejects(work())
  await updateTracker(
    db,
    store,
    { jobId, version: 1, finish: { token, result: 'Cancelled' } },
    paths,
  )
  await assert.rejects(work(), /no longer pending/)
})

void test('the board directory keeps all entries, including missing links, without mixing them into jobs', async (t) => {
  const { db, store, paths, close } = await setup()
  t.after(close)
  const gridJson = JSON.stringify({
    values: [
      ['Source attribution'],
      ['Source', 'Link'],
      ['First'],
      ['Second', 'javascript:void(0)'],
      ['Third', 'https://jobs.example.org/search'],
    ],
    links: [['https://board.example.org/'], [], []],
  })
  await db
    .insertInto('jobApplierWorkbook')
    .values({ name: 'Job Boards', importedAt: '2026-01-01', gridJson })
    .execute()
  const { boards } = await readJobBoards(db)
  assert.deepEqual(
    boards.map((b) => b.url),
    ['https://board.example.org/', '', 'https://jobs.example.org/search'],
  )
  assert.equal(boards[1].cells[0], 'Second')
  const tracker = await readTracker(db, store, paths)
  assert.equal(tracker.tabs.length, 0)
  assert.equal(tracker.jobs[0].source, 'LinkedIn')
  assert.equal(tracker.jobs.length, 2)
})
