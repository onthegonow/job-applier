import { receiveIntake, refreshOpportunities, listScoutJobs } from '../../src/job-applier/scout.js'
import { editApplication, readSubmission } from '../../src/job-applier/submission.js'
import { markupFile, recordComments } from '../../src/submissions/comments.js'
import { trackerActivity } from '../../src/job-applier/activity.js'
import {
  clearAnswer,
  indexPassages,
  saveAnswer,
  savedAnswers,
  savedNotes,
} from '../../src/job-applier/document-evidence.js'
import {
  requestProvider,
  resultSaved,
  saveTurn,
  startTurn,
} from '../../src/job-applier/codex-actions.js'
import { browserPermission } from '../../src/job-applier/codex-client.js'
import { claim, enqueue, settle, status, type Ticket } from '../../src/job-applier/codex-queue.js'
import { readReview, requestAssessment } from '../../src/job-applier/assessment.js'
import { readProfile, saveResearch } from '../../src/job-applier/companies.js'
import {
  extractCompanyPage,
  isSiteOf,
  publicPage,
  researchWebsite,
} from '../../src/job-applier/company-research.js'
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { sql, type Kysely } from 'kysely'
import type { DB } from '#job-db/schema.gen.js'
import { localSheetStore } from '../../src/job-applier/local-sheet-store.js'
import {
  jobApplierPaths,
  writeJson,
  writePrivate,
  loadCatalog,
} from '../../src/job-applier/storage.js'
import {
  answerPrivacyFields,
  captureSubmissionForm,
  getSubmissionForm,
  listSubmissionForms,
  listSubmissionQuestionTable,
  reviseSubmissionAnswer,
} from '../../src/job-applier/forms.js'
import { privacyAnswers } from '../lib/fixtures/areas/forms.js'
import { readPrivacyTerms, savePrivacyTerms } from '../../src/job-applier/privacy-terms.js'
import { CaptureInput } from '../../src/schemas/forms/forms.schemas.js'
import { TrackerChange } from '../../src/job-applier/tracker.schemas.js'
import {
  archiveOutOfScope,
  archiveTrackerJobs,
  readTracker,
  importJobs,
  updateTracker,
  verifiedAnswers,
  browserWork,
  coverStatus,
} from '../../src/job-applier/tracker.js'
import { jobBoards } from '../../src/job-search/job-boards.js'
import { setProviderForTests } from '../../src/providers/registry.js'
import { freshDatabase } from '../lib/fixtures/synthetic.js'
import { browserAssistant, field } from './fixtures/browser-assistant.js'
import { standInBrowser } from './fixtures/stand-in-browser.js'

// The workflow's steps in order, without its host. recover.test.ts runs the real one.
async function executeCodex(
  db: Kysely<DB>,
  store: ReturnType<typeof localSheetStore>,
  ticket: Ticket,
  paths: ReturnType<typeof jobApplierPaths>,
  work: Parameters<typeof browserAssistant>[0],
) {
  const { turn, attempt } = await claim(db, { getRun: async () => null }, ticket, 'run')
  if (turn !== 'mine') return status(db, ticket)
  const owned = { jobId: ticket.jobId, requestId: ticket.requestId, attempt: attempt! }
  const services = { kysely: db, catalogSheets: store }
  // A field call has only the app's own folder to go by.
  const before = process.env.JOB_APPLIER_ROOT
  process.env.JOB_APPLIER_ROOT = paths.root
  setProviderForTests(browserAssistant(work).provider)
  try {
    const provider = await requestProvider(db, owned)
    const started = await startTurn(services, { ...owned, provider }, 'run', paths)
    await saveTurn(services, started, paths)
  } catch (error) {
    const saved = await resultSaved(db, owned, paths)
    await settle(db, owned, { saved, reason: (error as Error).message })
  } finally {
    setProviderForTests(null)
    if (before === undefined) delete process.env.JOB_APPLIER_ROOT
    else process.env.JOB_APPLIER_ROOT = before
  }
  return status(db, ticket)
}

async function setup() {
  const db = await freshDatabase()
  const paths = jobApplierPaths(mkdtempSync(join(tmpdir(), 'tracker-test-')))
  const store = localSheetStore(db, undefined, paths)
  const job = {
    company: 'Example',
    title: 'Head of Product',
    url: 'https://linkedin.com/jobs/view/42/',
    versions: [],
    review: { market: 'Berlin', age: '3 days', pay: '€90k–120k' },
  }
  writeJson(join(paths.opportunities, 'jobs.json'), {
    '42': job,
    '43': { ...job, title: 'Lead PM' },
  })
  await importJobs(db, paths)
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
  assert.equal(complete.letterChecked, true)
  const updated = await updateTracker(
    db,
    store,
    { jobId: '42', version: complete.version, patch: { notes: 'Reviewed' } },
    paths,
  )
  assert.equal(updated.letterChecked, false)
  assert.equal(updated.letterPdf, 'empty')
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

void test('the job board directory that ships has unique entries, working links and no email address', () => {
  assert.equal(new Set(jobBoards.map((b) => b.id)).size, jobBoards.length)
  for (const { id, url } of jobBoards) if (url) assert.match(new URL(url).protocol, /^https?:$/, id)
  assert.doesNotMatch(JSON.stringify(jobBoards), /[\w.+-]+@[\w-]+\.\w/)
})

void test('shared employer, independent applications and one durable research request per submission', async (t) => {
  const { db, store, paths, close } = await setup()
  t.after(close)
  const index = async () => importJobs(db, paths)
  assert.deepEqual((await index()).pending, [])
  assert.equal((await db.selectFrom('jobApplierCompanies').selectAll().execute()).length, 1)
  assert.equal((await db.selectFrom('jobApplierJobs').selectAll().execute()).length, 2)
  const posting = await db
    .selectFrom('jobApplierJobs')
    .select(['ageAtCapture', 'compensation'])
    .where('jobId', '=', '42')
    .executeTakeFirstOrThrow()
  assert.deepEqual(posting, { ageAtCapture: '3 days', compensation: '€90k–120k' })
  const draft = await updateTracker(
    db,
    store,
    { jobId: '42', version: 0, patch: { completed: ['form'] } },
    paths,
  )
  assert.equal(draft.ticket, undefined)
  const first = await updateTracker(
    db,
    store,
    { jobId: '42', version: 1, patch: { status: 'Applied' } },
    paths,
  )
  assert.ok(first.ticket)
  const profile = () => readProfile(db, first.companyId)
  assert.equal((await profile())?.pending, true)
  const jobs = (await readTracker(db, store, paths)).jobs
  assert.equal(jobs.find((j) => j.id === '43')?.applied, '')
  const note = await updateTracker(
    db,
    store,
    { jobId: '42', version: 2, patch: { notes: 'Follow up' } },
    paths,
  )
  assert.equal(note.ticket, undefined)
  await db.updateTable('jobApplierCompanies').set({ researchDue: 0 }).execute()
  assert.deepEqual((await index()).pending, [first.ticket])
  assert.deepEqual((await index()).pending, [])
  const reading = {
    ...first.ticket,
    available: true,
    facts: { product: 'Original product', financing: 'Unsourced' },
  }
  assert.equal((await saveResearch(db, reading)).saved, true)
  assert.equal((await saveResearch(db, reading)).saved, false)
  assert.equal((await profile())?.financing, undefined)
  writeJson(join(paths.local, 'applications', '43', 'target.json'), {
    submitted: { confirmed: '2026-03-01T10:20:00Z' },
  })
  const [second] = (await index()).pending
  assert.ok(second)
  assert.equal(second.companyId, first.companyId)
  assert.notEqual(second.idempotencyKey, first.ticket.idempotencyKey)
  assert.deepEqual((await index()).pending, [])
  assert.equal((await saveResearch(db, reading)).saved, false)
  assert.equal(
    (
      await saveResearch(db, {
        ...second,
        available: true,
        facts: { employees: '25', employeesUrl: 'https://example.org/about' },
      })
    ).saved,
    true,
  )
  const company = await profile()
  assert.equal(company?.pending, false)
  assert.equal(company?.employees, '25')
  assert.equal(company?.product, 'Original product')
})

void test('each captured field and each quoted requirement resolves to the source job', async (t) => {
  const { db, capture, close } = await setup()
  t.after(close)
  const { formId } = await capture('Your experience', 'text')
  const fields = await sql<{
    jobId: string
    formId: string
    label: string
  }>`select job_id, form_id, label from job_applier_application_fields`.execute(db)
  assert.deepEqual(fields.rows, [{ jobId: '42', formId: formId, label: 'Your experience' }])
  const cells = [
    'req',
    'Mentoring',
    '',
    '',
    JSON.stringify([
      { jobId: '42', quote: 'Mentor PMs' },
      { jobId: '43', quote: 'Coach product leads' },
    ]),
  ]
  await db
    .insertInto('jobApplierCatalogRows')
    .values({
      tab: 'Job Requirements',
      recordId: 'req',
      localRow: 2,
      cellsJson: JSON.stringify(cells),
    })
    .execute()
  const refs = await sql<{
    jobId: string
    quote: string
  }>`select job_id, quote from job_applier_job_requirements order by job_id`.execute(db)
  assert.deepEqual(refs.rows, [
    { jobId: '42', quote: 'Mentor PMs' },
    { jobId: '43', quote: 'Coach product leads' },
  ])
})

void test('company evidence uses public attributed sources and excludes customer funding', async () => {
  const website = 'https://example.org/'
  const pages: Record<string, string> = {
    [website]: `<meta property="og:site_name" content="Example"><meta name="description" content="We build robots for pharmaceutical plants. We also provide training. Third sentence."><p>Our customer raised $75M.</p><p>We want every talk to build trust.” Hollow Robots provides its service on Example.</p><p>Example helps Hollow Robots cut its costs by half each year.</p><blockquote>Example is a partner that helps with everything.</blockquote><a href="/about">About</a><a href="/series-a">Funding</a>`,
    [website + 'about']:
      '<p>Example is a robotics company based in Berlin. We work with pharmaceutical manufacturers. Our mission is safer production.</p><script type="application/ld+json">{"@type":"Organization","industry":"Robotics","numberOfEmployees":{"value":75}}</script>',
    [website + 'series-a']: '<h1>Example raises €12M Series A</h1>',
  }
  const { facts } = await researchWebsite('EXAMPLE', { website }, async (url) => ({
    url,
    html: pages[url],
  }))
  assert.equal(facts.name, 'Example')
  assert.equal(
    facts.summary,
    'Example is a robotics company based in Berlin. We work with pharmaceutical manufacturers.',
  )
  const home = { url: website, html: pages[website] }
  assert.equal(
    extractCompanyPage(home, 'Example').facts.summary,
    undefined,
    'what customers say is no overview',
  )
  const defined = {
    ...home,
    html: '<title>Example | Robots</title><p>Example is a maker of robots for plants.</p>',
  }
  assert.equal(
    extractCompanyPage(defined, 'Example').facts.summary,
    'Example is a maker of robots for plants.',
  )
  assert.deepEqual(
    ['Example GmbH', 'Example', 'Another Example', 'Robot'].map((name) => isSiteOf(defined, name)),
    [true, true, false, false],
  )
  assert.equal(facts.industry, 'Robotics')
  assert.equal(
    facts.product,
    'We build robots for pharmaceutical plants. We also provide training.',
  )
  assert.equal(facts.financing, 'Example raises €12M Series A')
  assert.equal(facts.financingUrl, website + 'series-a')
  assert.equal(facts.employees, '75')
  assert.equal(facts.employeesUrl, website + 'about')
  assert.equal(publicPage('https://127.0.0.1/'), undefined)
  assert.equal(publicPage('https://other.example.org/', new URL(website)), undefined)
  assert.equal(
    (await researchWebsite('Example', { website }, async () => undefined)).available,
    false,
  )
  await assert.rejects(
    researchWebsite('Example', { website }, async () => {
      throw new Error('Temporary failure')
    }),
    /Temporary failure/,
  )
})

void test('tracker reads Jobs and preserves edits when a capture is replayed', async (t) => {
  const { db, store, paths, close } = await setup()
  t.after(close)
  await db
    .updateTable('jobApplierJobs')
    .set({ ageAtCapture: 'Two days', compensation: '€100k', title: 'Product Lead' })
    .where('jobId', '=', '42')
    .execute()
  await importJobs(db, paths)
  const tracker = async () => (await readTracker(db, store, paths)).jobs.find((j) => j.id === '42')
  const current = await tracker()
  assert.equal(current?.title, 'Product Lead')
  assert.equal(current?.cells[15], 'Two days')
  assert.equal(current?.compensation, '€100k')
  assert.equal(current?.url, 'https://linkedin.com/jobs/view/42/')
  await updateTracker(
    db,
    store,
    { jobId: '42', version: 0, patch: { notes: 'Saved progress' } },
    paths,
  )
  writeJson(join(paths.opportunities, 'jobs.json'), {
    '42': {
      company: 'Example',
      title: 'New role title',
      url: current?.url,
      versions: [],
      review: { age: '4 days' },
    },
  })
  assert.equal((await tracker())?.title, 'Product Lead')
  await importJobs(db, paths)
  assert.equal((await tracker())?.title, 'New role title')
  assert.equal((await tracker())?.notes, 'Saved progress')
})

void test('résumé completion saves highlighted evidence atomically and rechecking replaces it', async (t) => {
  const { db, store, paths, close } = await setup()
  t.after(close)
  const catalog = loadCatalog(paths)
  const path = 'archive/42/post.html'
  catalog['42'].versions.push({ path, saved: 'today' })
  writePrivate(
    join(paths.opportunities, path),
    '<article><p>Requirements</p><p>Lead teams</p><p>Write briefs</p></article>',
  )
  writeJson(join(paths.opportunities, 'jobs.json'), catalog)
  await importJobs(db, paths)
  const base = join(paths.local, 'applications/42')
  const template = '<div class="page"><p><span data-field="t1"></span></p></div>'
  writePrivate(join(base, 'resumes/eu/template.html'), template)
  writeJson(join(base, 'resumes/eu/draft.json'), { t1: 'Launched products and led teams.' })
  const criterion = { text: 'Lead teams', quote: 'Lead teams', group: 'core' as const }
  const resumeCriteria = [
    criterion,
    criterion,
    { text: 'Write briefs', quote: 'Write briefs', group: 'preferred' as const },
  ]
  const file = join(base, 'citations-eu.json')
  writeJson(
    file,
    ['Launched products', 'led teams', 'Outdated'].map((quote, start) => ({
      criterion,
      quote,
      start,
    })),
  )
  const check = (version: number, checked = true) =>
    updateTracker(
      db,
      store,
      { jobId: '42', version, patch: { completed: checked ? ['resume'] : [] }, resumeCriteria },
      paths,
    )
  const get = () =>
    db.selectFrom('jobApplierResumeEvidence').selectAll().orderBy('importance').execute()
  const original = (await readTracker(db, store, paths)).jobs.find((j) => j.id === '42')!
  const first = await check(original.version)
  const rows = await get()
  assert.equal(rows.length, 2)
  assert.equal(rows[0].jobId, '42')
  assert.equal(rows[0].document, 'eu')
  assert.equal(rows[1].passagesJson, '[]')
  assert.deepEqual(
    JSON.parse(rows[0].passagesJson).map((p: { current: boolean }) => p.current),
    [true, true, false],
  )
  const calls = await sql`select passage from job_applier_resume_callouts order by passage`.execute(
    db,
  )
  assert.deepEqual(calls.rows, [{ passage: 'Launched products' }, { passage: 'led teams' }])
  writeJson(file, [])
  const second = await check(first.version, false)
  assert.deepEqual(await get(), rows)
  await assert.rejects(check(original.version))
  await sql`create trigger block_save before insert on job_applier_resume_evidence begin select raise(abort,'test failure'); end`.execute(
    db,
  )
  await assert.rejects(check(second.version))
  assert.deepEqual(await get(), rows)
  await sql`drop trigger block_save`.execute(db)
  await check(second.version)
  assert.deepEqual(
    (await get()).map((r) => r.passagesJson),
    ['[]', '[]'],
  )
})

void test('Codex capture persists all fields and enables optional letter, then a review runs as a text task', async (t) => {
  const { db, store, paths, close } = await setup()
  t.after(close)
  const jobId = '42'
  const result = await updateTracker(db, store, { jobId, version: 0, request: 'capture' }, paths)
  const ticket = result.action!
  const threadId = crypto.randomUUID()
  const capture: Parameters<typeof executeCodex>[4] = async (turn) => {
    await turn.thread!.verify()
    await turn.thread!.opened(threadId)
    return {
      company: 'Example',
      title: 'Head of Product',
      url: 'https://example.org/apply',
      fields: [
        { label: 'Your experience', kind: 'number', required: true },
        { label: 'Upload', context: 'Cover letter (optional)', kind: 'file', required: false },
      ],
    }
  }
  assert.equal((await executeCodex(db, store, ticket, paths, capture)).state, 'done')
  assert.equal(
    (await executeCodex(db, store, ticket, paths, async () => assert.fail())).state,
    'done',
  )
  const saved = await readTracker(db, store, paths)
  const row = saved.jobs.find((j) => j.id === jobId)!
  assert.equal(row.pages, 1)
  assert.equal(row.cover, 'allowed')
  assert.equal(row.total, 4)
  assert.equal(row.requests.length, 0)
  const fields = await sql`select * from job_applier_application_fields where job_id='42'`.execute(
    db,
  )
  assert.equal(fields.rows.length, 2)
  const [form] = await listSubmissionForms(store, jobId)
  const page = await getSubmissionForm(store, jobId, form.formId, paths)
  assert.deepEqual(
    page.fields.map((f) => f.acceptsLetter),
    [false, true],
  )
  const key = { jobId, document: 'eu' as const }
  const { review } = await requestAssessment(
    {
      ...key,
      text: 'Managed people.',
      criteria: [{ text: 'Lead a team', quote: 'Lead a team', group: 'core' }],
    },
    paths,
  )
  const run = { ...key, kind: 'review' as const, requestId: review.revision }
  await enqueue(db, run)
  const activity = () => trackerActivity(db, saved.jobs, undefined, paths)
  const pending = (await activity()).find((a) => a.requestId === review.revision)
  assert.equal(pending?.state, 'queued')
  assert.equal(pending?.document, 'eu')
  assert.ok(!JSON.stringify(pending).includes('Managed people'))
  const completed = await executeCodex(db, store, run, paths, async (turn) => {
    assert.equal((await activity()).find((a) => a.requestId === review.revision)?.state, 'running')
    assert.equal(turn.capability, 'text')
    assert.equal(turn.thread, undefined)
    assert.match(turn.prompt, /Managed people/)
    return {
      findings: [
        { number: 1, status: 'covered', quotes: ['Managed people.'], reason: 'Direct evidence.' },
      ],
    }
  })
  assert.equal(completed.state, 'done')
  assert.equal(readReview(key, paths).review?.pending, false)
  assert.ok(!(await activity()).some((a) => a.requestId === review.revision))
})
void test('cancelled capture and a mismatched job cannot write questions', async (t) => {
  const { db, store, paths, close } = await setup()
  t.after(close)
  const jobId = '42'
  const task = await updateTracker(db, store, { jobId, version: 0, request: 'capture' }, paths)
  const stale = task.action!
  const active = (await updateTracker(db, store, { jobId, version: 1, request: 'capture' }, paths))
    .action!
  assert.equal(
    (await executeCodex(db, store, stale, paths, async () => assert.fail())).state,
    'cancelled',
  )
  await executeCodex(db, store, active, paths, async () => ({
    company: 'Example',
    title: 'Other job',
    url: 'https://example.org/apply',
    fields: [{ label: 'Test', kind: 'text', required: true }],
  }))
  assert.equal((await status(db, active)).reason, 'tab')
  assert.equal((await readTracker(db, store, paths)).jobs.find((j) => j.id === jobId)?.pages, 0)
})
void test('browser access matches only Computer Use browser prompts for the active turn', () => {
  const request = {
    threadId: 'thread',
    turnId: 'turn',
    serverName: 'cua_repl',
    mode: 'form',
    message: 'Allow Computer Use to use "Brave Browser"?',
    requestedSchema: { type: 'object', properties: {} },
  }
  const check = (change: object) => browserPermission({ ...request, ...change }, 'thread', 'turn')
  assert.ok(check({}))
  assert.ok(check({ turnId: null, message: 'Allow Computer Use to use "Google Chrome"?' }))
  for (const other of [
    { threadId: 'other' },
    { turnId: 'other' },
    { serverName: 'other' },
    { mode: 'url' },
    { message: 'Allow Computer Use to use "Terminal"?' },
    { requestedSchema: { type: 'object', properties: { password: {} } } },
  ]) {
    assert.equal(check(other), false)
  }
})
void test('a fill verifies the URL and reports continuation without advancing or submitting', async (t) => {
  const { db, store, paths, capture, close } = await setup()
  t.after(close)
  const jobId = '42'
  const { formId } = await capture('Years of experience in product management', 'number')
  const { fields } = await getSubmissionForm(store, jobId, formId, paths)
  const meta = { jobId, formId, questionId: fields[0].questionId, scope: 'job' as const }
  const draft = await reviseSubmissionAnswer(store, { ...meta, action: 'save', answer: '7' }, paths)
  const approved = await reviseSubmissionAnswer(
    store,
    { ...meta, action: 'approve', expectedAnswerId: draft.answerId },
    paths,
  )
  const row = async () => (await readTracker(db, store, paths)).jobs.find((j) => j.id === jobId)!
  for (const [nextAction, expected] of [
    ['next', /Capture next page/],
    ['submit', /Ready to submit/],
    ['unknown', /incomplete/],
  ] as const) {
    const queued = await updateTracker(
      db,
      store,
      {
        jobId,
        version: (await row()).version,
        request: 'fill',
        formId,
        answerIds: [approved.answerId],
      },
      paths,
    )
    const result = await executeCodex(db, store, queued.action!, paths, async (turn) => {
      await turn.thread!.verify()
      assert.match(turn.prompt, /Never advance or submit/)
      assert.deepEqual(
        await field(turn, 'approved_form_answers', { url: 'https://example.org/other' }),
        { stop: true, blocked: 'tab' },
      )
      const assignment = await field(turn, 'approved_form_answers', {
        url: 'https://example.org/apply',
      })
      assert.equal(assignment.action!.answer, '7')
      assert.equal((await status(db, queued.action!)).progress?.fields[0].state, 'filling')
      assert.deepEqual(await field(turn, 'report_form_field', { number: 1, state: 'filled' }), {
        done: true,
      })
      return { valid: true, review: true, nextAction }
    })
    assert.equal(result.state, nextAction === 'unknown' ? 'blocked' : 'done')
    if (nextAction !== 'unknown') {
      const saved = (await row()).verifiedPages![0]
      assert.equal(saved.formId, formId)
      assert.equal(saved.receiptId, queued.action!.requestId)
      assert.deepEqual(saved.fields, [{ fieldId: fields[0].fieldId, answerId: approved.answerId }])
    }
    assert.match((await status(db, queued.action!)).reason ?? (await row()).lastAction, expected)
    assert.equal((await row()).applied, '')
  }
})
void test('standing consent reaches the worker with each privacy field, and ends when it is withdrawn', async (t) => {
  const { db, store, paths, close } = await setup()
  t.after(close)
  const jobId = '42'
  const url = 'https://example.org/apply'
  const labels = Object.keys(privacyAnswers)
  const select = { kind: 'select', required: true }
  const fields = [
    { label: 'Years of experience', kind: 'number', required: true },
    { ...select, label: labels[0], options: ['Yes'] },
    { ...select, label: labels[1], options: ['No, I do not consent.', 'Yes, I consent.'] },
    { ...select, label: 'I agree to the privacy policy and a background check', options: ['Yes'] },
  ]
  // The last one mixes in something else, so it stays with the person and is optional here.
  fields[3].required = false
  const { formId } = await captureSubmissionForm(
    store,
    CaptureInput.parse({ jobId, capture: { url, fields } }),
    paths,
  )
  const page = await getSubmissionForm(store, jobId, formId, paths)
  const meta = { jobId, formId, questionId: page.fields[0].questionId, scope: 'job' as const }
  const draft = await reviseSubmissionAnswer(store, { ...meta, action: 'save', answer: '7' }, paths)
  const { answerId } = await reviseSubmissionAnswer(
    store,
    { ...meta, action: 'approve', expectedAnswerId: draft.answerId },
    paths,
  )
  const agree = async (yes: boolean) => {
    await savePrivacyTerms(db, yes)
    await answerPrivacyFields(store, jobId, yes, paths)
  }
  type Given = {
    label: string
    action: { answer: string; consent?: { how: string; givenAt: string } }
  }
  /** Fills the page as a worker does, and gives what it was handed. `after` runs after a field. */
  const fill = async (after = async (_label: string) => {}) => {
    const { version } = (await readTracker(db, store, paths)).jobs.find((j) => j.id === jobId)!
    const change = { jobId, version, request: 'fill' as const, formId, answerIds: [answerId] }
    const { action } = await updateTracker(db, store, change, paths)
    const given: Given[] = []
    const { state, reason } = await executeCodex(db, store, action!, paths, async (turn) => {
      let next = (await field(turn, 'approved_form_answers', { url })) as unknown as Given & {
        number?: number
        stop?: boolean
      }
      while (next.number) {
        given.push(next)
        await after(next.label)
        const report = { number: next.number, state: 'filled' }
        next = (await field(turn, 'report_form_field', report)) as unknown as typeof next
      }
      if (next.stop) return { blocked: 'review' }
      return { valid: true, review: true, nextAction: 'submit', humanCheck: true }
    })
    return { state, reason, given }
  }
  const off = await fill()
  assert.deepEqual([off.state, off.reason], ['blocked', 'incomplete'])
  assert.deepEqual(
    off.given.map(({ label }) => label),
    [fields[0].label],
  )
  await agree(true)
  const { changedAt } = await readPrivacyTerms(db)
  const on = await fill()
  assert.equal(on.state, 'done')
  const { lastAction } = (await readTracker(db, store, paths)).jobs.find((j) => j.id === jobId)!
  assert.equal(lastAction, 'Ready to submit – form complete. Only the human check is left for you.')
  assert.deepEqual(
    on.given.map(({ label, action }) => [label, action.answer, action.consent?.givenAt]),
    [
      [fields[0].label, '7', undefined],
      ...labels.map((label) => [label, privacyAnswers[label], new Date(changedAt!).toISOString()]),
    ],
  )
  for (const { action } of on.given.slice(1))
    assert.match(action.consent!.how, /^Standing consent in Job Applier’s Settings/)
  // Withdrawn while the form is being filled in: the next field is not handed out any more.
  const stopped = await fill(async (label) => {
    if (label === labels[0]) await savePrivacyTerms(db, false)
  })
  assert.deepEqual([stopped.state, stopped.given.length], ['blocked', 2])
  // What the person decided for one field stays, whatever the setting says.
  await agree(false)
  const about = { ...meta, questionId: page.fields[1].questionId }
  const own = async () =>
    (await listSubmissionQuestionTable(store, jobId, paths)).find(
      ({ questionId }) => questionId === about.questionId,
    )!.answer!
  const expectedAnswerId = (await own()).answerId
  await reviseSubmissionAnswer(
    store,
    { ...about, action: 'save', answer: 'Yes', expectedAnswerId },
    paths,
  )
  await agree(true)
  assert.deepEqual([(await own()).state, (await own()).origin], ['draft', undefined])
  await agree(false)
  assert.equal((await own()).state, 'draft')
})
void test('in the background browser a form takes only its approved answers and is never sent', async (t) => {
  const { db, store, paths, capture, close } = await setup()
  t.after(close)
  const jobId = '42'
  const { formId } = await capture('Why this job?', 'textarea')
  const { fields } = await getSubmissionForm(store, jobId, formId, paths)
  const meta = {
    jobId,
    formId,
    questionId: fields[0].questionId,
    scope: 'job' as const,
  }
  const draft = await reviseSubmissionAnswer(
    store,
    { ...meta, action: 'save', answer: 'Accept mine' },
    paths,
  )
  const approved = await reviseSubmissionAnswer(
    store,
    { ...meta, action: 'approve', expectedAnswerId: draft.answerId },
    paths,
  )
  const queued = await updateTracker(
    db,
    store,
    {
      jobId,
      version: 0,
      request: 'fill',
      formId,
      answerIds: [approved.answerId],
    },
    paths,
  )
  const result = await executeCodex(db, store, queued.action!, paths, async (turn) => {
    const { call, did } = standInBrowser({ kysely: db, catalogSheets: store }, 'form', turn)
    const url = 'https://example.org/apply'
    assert.deepEqual(await call('browser_open', { url: 'https://other.example/apply' }), {
      stop: true,
      blocked: 'tab',
    })
    await call('browser_open', { url })
    const set = (value: string) => call('browser_set', { ref: 1, value })
    // Nothing is assigned yet.
    assert.ok((await set('Accept mine')).refused)
    await call('approved_form_answers', { url })
    assert.ok((await set('Something else')).refused)
    assert.ok((await call('browser_attach', { ref: 1 })).refused)
    await set('Accept mine')
    for (const control of [
      { names: ['Submit application'] },
      { names: ['Senden'] },
      { names: ['Next'] },
      { names: ['', 'Save and continue'] },
      { names: ['Accept mine'] },
      { role: 'option', names: ['Accept all'] },
      { role: 'option', names: ['Accept mine'], submits: true },
      { names: ['Go'], submits: true },
      { names: ['About us'], leaves: true },
    ])
      assert.ok((await call('browser_click', { ref: 1 }, control)).refused, control.names[0])
    await call('browser_click', { ref: 1 }, { names: ['Country'] })
    // The assigned answer can be picked from a list, also when it is worded like a button.
    await call('browser_click', { ref: 1 }, { role: 'option', names: ['Accept mine'] })
    assert.deepEqual(did, ['open ' + url, 'set Accept mine', 'click Country', 'click Accept mine'])
    await call('report_form_field', { number: 1, state: 'filled' })
    return { valid: true, review: true, nextAction: 'submit' }
  })
  assert.equal(result.state, 'done')
})
void test('an outreach request saves a draft on the intended job without marking it applied', async (t) => {
  const { db, store, paths, close } = await setup()
  t.after(close)
  const request = await updateTracker(
    db,
    store,
    { jobId: '42', version: 0, request: 'lead' },
    paths,
  )
  const result = await executeCodex(db, store, request.action!, paths, async (turn) => {
    await turn.thread!.verify()
    assert.match(turn.prompt, /Never send or connect/)
    return {
      lead: 'Sample',
      profile: 'https://www.linkedin.com/in/example/',
      message: 'Draft only',
    }
  })
  assert.equal(result.state, 'done')
  const rows = (await readTracker(db, store, paths)).jobs
  const job = rows.find((j) => j.id === '42')!
  assert.equal(job.message, 'Draft only')
  assert.equal(job.applied, '')
  assert.equal(rows.find((j) => j.id === '43')?.message, '')
})

void test('reusable notes deduplicate evidence across rankings and never recycle drafts as facts', async (t) => {
  const { db, close } = await setup()
  t.after(close)
  const body = 'I led two PMs.'
  const requirements = ['A', 'B'].map((id) => ({
    id,
    text: 'criterion ' + id,
    quote: 'posting ' + id,
    importance: 'required' as const,
    kind: 'qualification' as const,
  }))
  const snapshot = { id: '42', document: 'letter' as const, sourceHash: 'archive', requirements }
  const finding = {
    validation: {
      findings: [1, 2].map((number) => ({
        number,
        status: 'covered' as const,
        reason: 'Evidence',
        quotes: [body],
      })),
    },
  }
  for (let i = 0; i < 2; i++) await indexPassages(db, snapshot, finding, 'rev')
  const narratives = await db.selectFrom('jobApplierNarratives').selectAll().execute()
  assert.equal(narratives.length, 1)
  const links = await db.selectFrom('jobApplierNarrativeLinks').selectAll().execute()
  assert.equal(links.length, 2)
  assert.deepEqual(await savedNotes(db, '42', ['B', 'A']), [])
  for (const row of links)
    await db
      .insertInto('jobApplierNarrativeLinks')
      .values({ ...row, kind: 'dictation' })
      .execute()
  await db
    .insertInto('jobApplierNarrativeLinks')
    .values({ ...links[0], kind: 'exclusion' })
    .execute()
  assert.equal((await savedNotes(db, '42', ['A'])).length, 2)
  assert.deepEqual(await savedNotes(db, '43', ['B']), [
    { body, kind: 'dictation', requirements: [1] },
  ])
  assert.deepEqual(await savedNotes(db, '43', ['C']), [])

  // An answer to a question is one of these notes: a fact for any job, a no for this one alone.
  const question = (id: string) => ({
    ...{ id, question: 'Have you led ' + id + '?', helps: 'Shows it.', field: 't5' },
    requirementIds: ['A'],
  })
  await db.deleteFrom('jobApplierNarrativeLinks').execute()
  await saveAnswer(db, snapshot, 'run', question('q1'), 'Yes, for a bakery.')
  const [fact] = await savedNotes(db, '43', ['A'])
  assert.match(
    fact.body,
    /^Yes, for a bakery\.\n\nThe question, which states no fact: Have you led/,
  )
  assert.deepEqual((await savedAnswers(db, '42')).declined, [])
  await saveAnswer(db, snapshot, 'run', question('q1'), null)
  assert.deepEqual(await savedNotes(db, '43', ['A']), [])
  const [no, ...rest] = await savedNotes(db, '42', ['A'])
  assert.deepEqual([no.kind, rest], ['exclusion', []])
  assert.match(no.body, /Never claim it, and never ask/)
  assert.deepEqual(await savedAnswers(db, '42'), {
    answers: [{ runId: 'run', question: 'q1', asked: 'Have you led q1?', kind: 'no', text: '' }],
    declined: ['A'],
  })
  assert.deepEqual((await savedAnswers(db, '43')).declined, [])
  await clearAnswer(db, '42', 'run', 'q1')
  assert.deepEqual(await savedAnswers(db, '42'), { answers: [], declined: [] })
})

void test('two fields that share an answer need its ID once', () => {
  const row = (fieldId: string, observedQuestion: string) => ({
    ...{ formId: 'f', fieldId, jobId: '42', kind: 'text', classification: 'standard' },
    ...{ observedQuestion, context: '', options: [] },
    answer: { answerId: 'same', state: 'approved', scope: 'job', sourceJobId: '42', answer: 'Sam' },
  })
  const rows = [row('1', 'First Name'), row('2', 'Preferred First Name')]
  const verify = (ids: string[]) => verifiedAnswers(rows as never, 'f', ids).map((a) => a.fieldId)
  assert.deepEqual(verify(['same']), ['1', '2'])
  assert.deepEqual(verify(['same', 'same']), ['1', '2'])
  assert.throws(() => verify(['same', 'other']), /answers have changed/)
  rows[1].observedQuestion = 'I agree to the terms of employment'
  assert.throws(() => verify(['same']), /Only reviewed job answers/)
})
void test('browser verification survives a closed handoff and invalidates only a changed answer', async (t) => {
  const { db, store, paths, close } = await setup()
  t.after(close)
  const jobId = '42'
  const url = 'https://example.org/apply'
  const { formId } = await captureSubmissionForm(
    store,
    {
      jobId,
      capture: {
        url,
        fields: [
          { label: 'Autofill from resume', kind: 'file', required: false },
          { label: 'Years of experience', kind: 'number', required: true },
          {
            label: 'Privacy Policy',
            kind: 'radio',
            required: true,
            context: 'Processing for recruitment purposes',
            options: ['Yes', 'No'],
          },
        ],
      },
    },
    paths,
  )
  const { fields } = await getSubmissionForm(store, jobId, formId, paths)
  const meta = { jobId, formId, questionId: fields[1].questionId, scope: 'job' as const }
  const draft = await reviseSubmissionAnswer(store, { ...meta, action: 'save', answer: '7' }, paths)
  const approved = await reviseSubmissionAnswer(
    store,
    { ...meta, action: 'approve', expectedAnswerId: draft.answerId },
    paths,
  )
  // The setting is off, so the person's own yes for this one application is what counts.
  const about = { ...meta, questionId: fields[2].questionId }
  const yes = await reviseSubmissionAnswer(
    store,
    { ...about, action: 'save', answer: 'Yes' },
    paths,
  )
  await reviseSubmissionAnswer(
    store,
    { ...about, action: 'approve', expectedAnswerId: yes.answerId },
    paths,
  )
  const own = (await listSubmissionQuestionTable(store, jobId, paths)).find(
    ({ fieldId }) => fieldId === fields[2].fieldId,
  )!.answer!
  const fieldIds = fields.slice(1).map((f) => f.fieldId)
  const verification = {
    formId,
    url,
    fieldIds,
    nextAction: 'submit' as const,
    answerIds: [approved.answerId, own.answerId],
  }
  const save = (data: typeof verification) =>
    updateTracker(db, store, { jobId, version: 0, verification: data }, paths)
  for (const invalid of [
    { fieldIds: fieldIds.slice(0, 1) },
    { fieldIds: fields.map((f) => f.fieldId) },
    { fieldIds: [fieldIds[1], fieldIds[1]] },
    { url: 'https://example.org/other' },
  ])
    await assert.rejects(save({ ...verification, ...invalid }))
  await save(verification)
  const row = async () => (await readTracker(db, store, paths)).jobs.find((j) => j.id === jobId)!
  assert.deepEqual(
    (await row()).verifiedPages![0].fields.map((f) => f.fieldId),
    fieldIds,
  )
  assert.match((await row()).lastAction, /Ready to submit/)
  await reviseSubmissionAnswer(
    store,
    { ...meta, action: 'save', answer: '8', expectedAnswerId: approved.answerId },
    paths,
  )
  assert.deepEqual(
    (await row()).verifiedPages![0].fields.map((f) => f.fieldId),
    [fieldIds[1]],
  )
  assert.equal((await row()).lastAction, '')
  await assert.rejects(updateTracker(db, store, { jobId, version: 1, verification }, paths))
})

/** A job of this status whose form is filled in and verified, so the person can confirm it. */
async function readyToConfirm(t: TestContext, status: string) {
  const { db, store, paths, capture, close } = await setup()
  t.after(close)
  const jobId = '42'
  const { formId } = await capture('Years of experience', 'number')
  const {
    fields: [field],
  } = await getSubmissionForm(store, jobId, formId, paths)
  const meta = { jobId, formId, questionId: field.questionId, scope: 'job' as const }
  const draft = await reviseSubmissionAnswer(store, { ...meta, action: 'save', answer: '7' }, paths)
  const { answerId } = await reviseSubmissionAnswer(
    store,
    { ...meta, action: 'approve', expectedAnswerId: draft.answerId },
    paths,
  )
  const confirm = (version: number) =>
    updateTracker(db, store, { jobId, version, confirmSubmission: true }, paths)
  await assert.rejects(confirm(0))
  const ready = await updateTracker(
    db,
    store,
    {
      jobId,
      version: 0,
      verification: {
        formId,
        url: 'https://example.org/apply',
        fieldIds: [field.fieldId],
        answerIds: [answerId],
        nextAction: 'submit',
      },
    },
    paths,
  )
  const row = await db
    .selectFrom('jobApplierApplications')
    .select('dataJson')
    .where('jobId', '=', jobId)
    .executeTakeFirstOrThrow()
  await db
    .updateTable('jobApplierApplications')
    .set({
      dataJson: JSON.stringify({
        ...JSON.parse(row.dataJson),
        status,
        baseline: { status: 'New' },
      }),
    })
    .where('jobId', '=', jobId)
    .execute()
  return { db, store, paths, jobId, meta, answerId, confirm: () => confirm(ready.version) }
}
void test('confirming a submission keeps an interview status and records the date', async (t) => {
  const { confirm } = await readyToConfirm(t, 'Interview Requested')
  const { applied, status, baseline } = await confirm()
  assert.match(applied, /^\d{4}-\d{2}-\d{2}$/)
  assert.deepEqual([status, baseline], ['Interview Requested', { status: 'Applied' }])
})
void test('tray confirmation freezes the verified revision and steps once, leaving outreach open', async (t) => {
  const { db, store, paths, jobId, meta, answerId, confirm } = await readyToConfirm(t, 'New')
  // One tracked change of the person's own is open with a reply, one was accepted, one has no record.
  const place = { jobId, document: 'resume' as const, region: 'eu' as const, run: 'manual' }
  const mark = (type: string) => ({ suggestion_c1: { id: 'c1', userId: 'local', type } })
  const markup = {
    fields: {},
    value: [
      {
        children: [
          { text: 'Old', ...mark('remove') },
          { text: 'New', ...mark('insert') },
        ],
      },
    ],
    discussions: [
      { id: 'c1', suggestion: true, comments: ['Before times were kept', 'Shorter'] },
      { id: 'c0', suggestion: true, comments: ['Decided long ago'] },
    ],
  }
  writeJson(markupFile(place, jobId, 'manual', paths), JSON.stringify(markup))
  const entries = [
    { id: 'e1', kind: 'comment' as const, thread: 'c1', body: 'Shorter' },
    { id: 'e2', kind: 'accept' as const, thread: 'c2', before: 'Led', after: 'Ran' },
  ]
  await recordComments(db, place, entries)
  await recordComments(db, place, entries)
  const saved = await confirm()
  assert.match(saved.applied, /^\d{4}-\d{2}-\d{2}$/)
  assert.ok(Date.parse(saved.submittedAt!))
  assert.equal(saved.status, 'Applied')
  assert.deepEqual(saved.baseline, { status: 'Applied' })
  const { version } = saved
  await assert.rejects(updateTracker(db, store, { jobId, version, confirmSubmission: true }, paths))
  await assert.rejects(
    updateTracker(db, store, { jobId, version, patch: { applied: '', status: 'New' } }, paths),
  )
  await assert.rejects(
    updateTracker(db, store, { jobId, version, patch: { completed: ['resume'] } }, paths),
  )
  await assert.rejects(updateTracker(db, store, { jobId, version, request: 'capture' }, paths))
  await assert.rejects(
    editApplication(db, jobId, async () => assert.fail('write after confirmation'), paths),
    /locked/,
  )
  await editApplication(db, '43', async () => {}, paths)
  const outreach = await updateTracker(
    db,
    store,
    { jobId, version, patch: { completed: ['outreach'], message: 'Draft' } },
    paths,
  )
  assert.equal(outreach.submittedAt, saved.submittedAt)
  assert.equal(outreach.message, 'Draft')
  await reviseSubmissionAnswer(
    store,
    { ...meta, action: 'save', answer: '8', expectedAnswerId: answerId },
    paths,
  )
  const reopened = () => readSubmission({ kysely: db, catalogSheets: store }, jobId, paths)
  await recordComments(db, place, [{ id: 'e3', kind: 'reject', thread: 'c3', before: 'Late' }])
  const sent = await reopened()
  const { snapshot, frozen, review } = sent
  assert.equal(frozen, true)
  const [open, ...more] = review.comments.resume.open
  assert.deepEqual([open.before, open.after, open.author, more], ['Old', 'New', 'person', []])
  assert.deepEqual(
    open.replies.map(({ text, atMs }) => [text, !!atMs]),
    [
      ['Before times were kept', false],
      ['Shorter', true],
    ],
  )
  const history = ({ review }: typeof sent) =>
    review.comments.resume.history.map((each) => [each.state, each.before, !!each.atMs])
  const kept = [
    ['accepted', 'Led', true],
    ['unknown', null, false],
  ]
  assert.deepEqual(history(sent), kept)
  // What was sent before all this was kept is read from what is saved now, and says so.
  await db
    .updateTable('jobApplierSubmissions')
    .set({ snapshotJson: JSON.stringify(snapshot) })
    .execute()
  const old = await reopened()
  assert.deepEqual([old.frozen, old.snapshot?.pages.length], [false, 1])
  assert.deepEqual(history(old), [['rejected', 'Late', true], ...kept])
  assert.equal(snapshot?.pages[0].fields[0].answer, '7')
  assert.equal(snapshot?.pages[0].fields[0].verified, true)
  assert.equal((await db.selectFrom('jobApplierSubmissions').selectAll().execute()).length, 1)
  await db.deleteFrom('jobApplierSubmissions').execute()
  const unsaved = await reopened()
  assert.deepEqual(
    [unsaved.snapshot, unsaved.frozen, history(unsaved)],
    [null, false, history(old)],
  )
})

void test('archived opportunities stay discoverable by ID and restore with their star and progress', async (t) => {
  const { db, store, paths, close } = await setup()
  t.after(close)
  const jobId = '123456'
  const file = join(paths.opportunities, 'jobs.json')
  writeJson(file, {})
  writeJson(join(paths.local, 'profile.json'), { markets: {}, priority: [], networkCap: 1 })
  const scout = async (text: string) => {
    const body = 'About the job ' + text.repeat(30)
    refreshOpportunities(
      [
        {
          title: 'Product Lead',
          header: 'Example\nProduct Lead\nCity · 2 days ago\nApply',
          url: 'https://www.linkedin.com/jobs/view/' + jobId + '/',
          body,
          html: '<p>' + body + '</p>',
        },
      ],
      {},
      paths,
    )
    await importJobs(db, paths)
  }
  const lookup = async () => {
    const results = (await readTracker(db, store, paths)).jobs.filter((j) => j.id === jobId)
    assert.equal(results.length, 1)
    return results[0]
  }
  await scout('Design products. ')
  const starred = await updateTracker(
    db,
    store,
    { jobId, version: 0, patch: { selected: true, notes: 'Follow up', completed: ['form'] } },
    paths,
  )
  const hide = { jobs: [{ jobId, version: starred.version }], reason: 'not_a_fit' as const }
  assert.equal((await archiveTrackerJobs(db, hide)).changed, 1)
  assert.equal((await archiveTrackerJobs(db, hide)).changed, 0)
  await scout('Design products. ')
  assert.equal(listScoutJobs(paths)[0].versions.length, 1)
  await scout('Design new products. ')
  assert.equal(listScoutJobs(paths)[0].versions.length, 2)
  const hidden = await lookup()
  assert.equal(hidden.hiddenFromTracker, true)
  assert.equal(hidden.downloaded, true)
  const { reason, by } = hidden.archived!
  assert.deepEqual([reason, by], ['not_a_fit', 'person'])
  await archiveTrackerJobs(db, { jobs: [{ jobId, version: hidden.version }], reason: null })
  const restored = await lookup()
  assert.deepEqual([restored.hiddenFromTracker, restored.archived], [false, undefined])
  assert.equal(restored.selected, true)
  assert.deepEqual(restored.completed, ['form'])
  assert.equal(restored.notes, 'Follow up')
})

void test('a review that finds a job out of scope archives it once, and only while it is undecided', async (t) => {
  const { db, store, paths, close } = await setup()
  t.after(close)
  const file = join(paths.opportunities, 'jobs.json')
  const catalog = loadCatalog(paths)
  const out = { ...catalog['42'], review: { ...catalog['42'].review, track: false } }
  writeJson(file, { '42': out, '43': out, '44': out, '45': out })
  await updateTracker(db, store, { jobId: '43', version: 0, patch: { selected: true } }, paths)
  await db
    .insertInto('jobApplierJobScores')
    .values({ jobId: '42', batch: 'b', inputHash: 'waits' })
    .execute()
  const review = () => archiveOutOfScope(db, ['42', '43'])
  const hidden = async () =>
    (await readTracker(db, store, paths)).jobs.filter((j) => j.hiddenFromTracker).map((j) => j.id)

  assert.equal((await review()).changed, 1)
  assert.deepEqual(await hidden(), ['42'], 'the starred job stays')
  assert.deepEqual(await db.selectFrom('jobApplierJobScores').selectAll().execute(), [])
  // The review can come before the job is listed.
  await importJobs(db, paths)
  assert.deepEqual((await hidden()).sort(), ['42', '44', '45'])
  const jobs = (await readTracker(db, store, paths)).jobs
  assert.ok(jobs.every((j) => j.status === 'New'))

  const { version } = jobs.find((j) => j.id === '42')!
  await archiveTrackerJobs(db, { jobs: [{ jobId: '42', version }], reason: null })
  assert.equal((await review()).changed, 0)
  writeJson(file, { '42': { ...out, title: 'VP of Product' }, '43': out, '44': out, '45': out })
  await importJobs(db, paths)
  assert.deepEqual((await hidden()).sort(), ['44', '45'], 'the restored job stays')
})

void test('bulk archive rolls back if another tab changes any selected job', async (t) => {
  const { db, store, paths, close } = await setup()
  t.after(close)
  const jobs = ['42', '43'].map((jobId) => ({ jobId, version: 0 }))
  await updateTracker(db, store, { ...jobs[1], patch: { notes: 'Changed' } }, paths)
  await assert.rejects(
    archiveTrackerJobs(db, { jobs, reason: 'not_a_fit' as const }),
    /tracker changed/,
  )
  const all = (await readTracker(db, store, paths)).jobs
  assert.ok(all.every((j) => !j.hiddenFromTracker))
  assert.equal(all.find((j) => j.id === '42')?.version, 0)
  jobs[1].version = 1
  assert.equal((await archiveTrackerJobs(db, { jobs, reason: 'not_a_fit' as const })).changed, 2)
  assert.equal(
    (await readTracker(db, store, paths)).jobs.filter((j) => j.hiddenFromTracker).length,
    2,
  )
})

void test('star queues one download, validates the job, and preserves tracker edits on replay', async (t) => {
  const { db, store, paths, close } = await setup()
  t.after(close)
  writeJson(join(paths.opportunities, 'jobs.json'), {})
  writeJson(join(paths.local, 'profile.json'), { markets: {}, priority: [], networkCap: 1 })
  const star = (version: number, selected: boolean) =>
    updateTracker(db, store, { jobId: '42', version, patch: { selected } }, paths)
  const job = async () => (await readTracker(db, store, paths)).jobs.find((j) => j.id === '42')!
  const first = await star(0, true)
  assert.ok(first.action)
  assert.equal((await job()).downloadState, 'queued')
  assert.equal((await star(1, true)).action, undefined)
  await star(2, false)
  assert.equal((await status(db, first.action)).state, 'cancelled')
  const browser =
    (id: string) =>
    async ({ prompt }: { prompt: string }) => {
      const token = prompt.match(/intake\/([\w-]{32})/)![1]
      const body = 'About the job ' + 'Lead product teams. '.repeat(30)
      await receiveIntake(
        token,
        [
          {
            url: 'https://www.linkedin.com/jobs/view/' + id + '/',
            title: 'Head of Product',
            header: 'Example\nHead of Product\nBerlin',
            body,
            html: '<div>' + body + '</div>',
          },
        ],
        paths,
        // A desktop app may collect the task hours later.
        Date.now() + 6 * 60 * 60_000,
      )
      return { saved: true }
    }
  const mismatch = await star(3, true)
  assert.equal(
    (await executeCodex(db, store, mismatch.action!, paths, browser('43'))).state,
    'blocked',
  )
  assert.equal((await job()).downloadState, 'blocked')
  assert.equal(listScoutJobs(paths).length, 0)
  await star(4, false)
  const retry = await star(5, true)
  await updateTracker(db, store, { jobId: '42', version: 6, patch: { notes: 'Keep' } }, paths)
  assert.equal((await executeCodex(db, store, retry.action!, paths, browser('42'))).state, 'done')
  await executeCodex(db, store, retry.action!, paths, async () => assert.fail('duplicate turn'))
  await importJobs(db, paths)
  const saved = await job()
  assert.equal(saved.downloaded, true)
  assert.equal(saved.downloadState, undefined)
  assert.equal(saved.notes, 'Keep')
  assert.equal(saved.location, 'Berlin')
  assert.equal(saved.selected, true)
  assert.equal(listScoutJobs(paths)[0].versions.length, 1)
  await star(7, false)
  assert.equal((await star(8, true)).action, undefined)
})

void test('interview statuses are stamped by the server and do not submit an application', async (t) => {
  const { db, store, paths, close } = await setup()
  t.after(close)
  const read = async () => (await readTracker(db, store, paths)).jobs.find((j) => j.id === '42')!
  const change = async (patch: Record<string, unknown>) =>
    updateTracker(
      db,
      store,
      TrackerChange.parse({ jobId: '42', version: (await read()).version, patch }),
      paths,
    )
  // A row stored before this version loads and can still be changed.
  const row = await db
    .selectFrom('jobApplierApplications')
    .select('dataJson')
    .where('jobId', '=', '42')
    .executeTakeFirstOrThrow()
  await db
    .updateTable('jobApplierApplications')
    .set({ dataJson: JSON.stringify({ ...JSON.parse(row.dataJson), status: 'Interviewing' }) })
    .where('jobId', '=', '42')
    .execute()
  assert.equal((await read()).status, 'Interviewing')
  assert.equal((await read()).statusSetAt, undefined)

  const before = Date.now()
  const moved = await change({ status: 'Interview Scheduled', statusSetAt: 1 })
  assert.ok(moved.statusSetAt! >= before)
  assert.equal(moved.applied, '')
  assert.equal(moved.submittedAt, undefined)
  assert.equal(moved.ticket, undefined)
  const noted = await change({ notes: 'Call booked', statusSetAt: 1 })
  assert.equal(noted.statusSetAt, moved.statusSetAt)
  assert.equal((await read()).statusSetAt, moved.statusSetAt)
  assert.deepEqual(noted.baseline, { status: 'Interview Scheduled', at: moved.statusSetAt })
  // Still open, so the earlier stage can be chosen again.
  assert.equal((await change({ status: 'In review' })).status, 'In review')
})
