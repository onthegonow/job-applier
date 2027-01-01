import { documentStates } from '../../src/job-applier/applications.js'
import { Assignment } from '../../src/job-applier/form-steps.js'
import { planFields, withheldDocument } from '../../src/job-applier/fill-fields.js'
import assert from 'node:assert/strict'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import type { z } from 'zod'
import type { DocumentComment as Comment } from '../../src/submissions/review.schemas.js'
import { CaptureInput } from '../../src/schemas/forms/forms.schemas.js'
import { replaceMain } from '../../src/job-applier/drafts.js'
import { captureSubmissionForm } from '../../src/job-applier/forms.js'
import { letterPdfStates } from '../../src/job-applier/letter-pdf.js'
import { letterPdfStatus, letters } from '../../src/job-applier/letters.js'
import { letterDate } from '../../src/job-applier/pdf.js'
import { resumeBase } from '../../src/job-applier/resume-base.js'
import { localSheetStore } from '../../src/job-applier/local-sheet-store.js'
import { archiveOpportunity } from '../../src/job-applier/scout.js'
import {
  applicationFolder,
  digest,
  writeJson,
  writePrivate,
} from '../../src/job-applier/storage.js'
import { importJobs, readTracker } from '../../src/job-applier/tracker.js'
import { setMachineForTests } from '../../src/providers/detect.js'
import { taskQueue } from '../../src/providers/task-queue.js'
import {
  bakerJob,
  bakerFocus,
  bakerLetter,
  bakerLine,
  bakerReading,
  bakerRequirements,
  bakerReviewed,
  bakerTailored,
  documentAsked,
  judgedMissing,
  plainRenderer,
} from '../lib/fixtures/areas/documents.js'
import { localApp, until } from '../lib/fixtures/local-app.js'
import { setEnv } from '../lib/fixtures/set-env.js'

async function setup(t: TestContext, completed = ['letter']) {
  const app = await localApp(t)
  const { paths, db, runs } = app
  writeJson(join(paths.opportunities, 'jobs.json'), {
    '42': {
      company: 'Example',
      title: 'Product Manager',
      url: 'https://www.linkedin.com/jobs/view/42/',
      review: { market: 'Berlin' },
      versions: [{ path: 'archive/42/job.html', saved: '2026-10-25' }],
    },
  })
  writePrivate(join(paths.opportunities, 'archive/42/job.html'), '<article>Synthetic.</article>')
  writeJson(join(paths.local, 'letter-profile.json'), {
    linkedin: 'https://www.linkedin.com/in/example/',
    checked: '2026-12-17',
    stories: [],
    facts: [],
    management: { text: '' },
    technical: { text: '' },
  })
  const html =
    '<main class="page"><header><h1>Example Person</h1><a href="mailto:test@example.org">Mail</a>' +
    '<a href="https://example.org">Site</a></header><p>linkedin.com/in/example</p></main>'
  const master = join(paths.local, 'resumes/published/EU')
  writePrivate(join(master, 'index.html'), html)
  writePrivate(join(master, 'resume.pdf'), '%PDF-synthetic')
  writeJson(join(master, 'manifest.json'), {
    region: 'EU',
    sha256: digest('%PDF-synthetic'),
    html_sha256: digest(html),
  })
  await importJobs(db, paths)
  const store = localSheetStore(db, undefined, paths)
  const fields = [{ label: 'Cover Letter (optional)', kind: 'file', required: false }]
  await captureSubmissionForm(
    store,
    CaptureInput.parse({ jobId: '42', capture: { url: 'https://example.org/apply', fields } }),
    paths,
  )
  const { dataJson } = await db
    .selectFrom('jobApplierApplications')
    .select('dataJson')
    .executeTakeFirstOrThrow()
  await db
    .updateTable('jobApplierApplications')
    .set({ dataJson: JSON.stringify({ ...JSON.parse(dataJson), completed }) })
    .execute()
  const draft = await letters('open', '42', { region: 'EU' }, paths)
  const letterRuns = () => runs.listRuns({ workflowName: 'refreshLetterPdf' })
  return {
    ...app,
    /** Launch looks for missing PDFs too. It is over before a test saves anything. */
    async start(hold?: string) {
      await app.start(hold)
      await app.launched()
    },
    draft,
    letterRuns,
    pdf: join(paths.applier, '42/output/pdf/Example-Person-Cover-Letter.pdf'),
    ready: () => until('the PDF', async () => letterPdfStatus('42', paths) === 'ready'),
    settled: () =>
      until('settled runs', async () => {
        const all = await letterRuns()
        return all.length > 0 && all.every((run) => run.status !== 'running') && all
      }),
    text: async () => (await letters('open', '42', {}, paths)).text,
    row: async () => (await readTracker(db, store, paths)).jobs[0],
  }
}
const save = (version: string, text: string) => ({ id: '42', action: 'save', version, text })

void test('autosaves settle into one published PDF of the last revision', async (t) => {
  const f = await setup(t)
  // The pause that lets saves settle lasts until all three are saved.
  await f.start('1s')
  let { version } = f.draft
  for (const text of ['One', 'One two', 'One two three'])
    version = (await f.post('/editor/editCoverLetter', save(version, text))).version
  await f.hurry()
  await f.ready()
  const runs = await f.settled()
  assert.deepEqual(runs.map((run) => (run.output as { state: string }).state).sort(), [
    'ready',
    'skipped',
    'skipped',
  ])
  assert.equal(readFileSync(f.pdf).subarray(0, 5).toString(), '%PDF-')
  assert.equal((await f.post('/editor/tracker', {})).jobs[0].letterPdf, 'ready')
})

void test('a crash between the save and the workflow start is finished at the next launch', async (t) => {
  const f = await setup(t)
  await f.start()
  const died = f.dieStarting('refreshLetterPdf')
  void f.post('/editor/editCoverLetter', save(f.draft.version, 'Saved, then the app died.'))
  await died
  assert.equal(await f.text(), 'Saved, then the app died.')
  assert.deepEqual(await f.letterRuns(), [])
  assert.equal(existsSync(f.pdf), false)
  await f.start()
  await f.ready()
  assert.equal((await f.settled()).length, 1)
})

void test('completing the letter step survives the same crash', async (t) => {
  const f = await setup(t, [])
  await letters('save', '42', { version: f.draft.version, text: 'Finished letter.' }, f.paths)
  await f.start()
  const died = f.dieStarting('refreshLetterPdf')
  const { version } = await f.row()
  void f.post('/editor/tracker/change', { jobId: '42', version, patch: { completed: ['letter'] } })
  await died
  assert.deepEqual((await f.row()).completed, ['letter'])
  assert.deepEqual(await f.letterRuns(), [])
  await f.start()
  await f.ready()
})

void test('a run that started before the crash is resumed, not started again', async (t) => {
  const f = await setup(t)
  await f.start('1s')
  await f.post('/editor/editCoverLetter', save(f.draft.version, 'Killed while settling.'))
  await f.kill()
  const [before] = await f.letterRuns()
  assert.equal(before.status, 'running')
  assert.equal(existsSync(f.pdf), false)
  await f.start()
  await f.ready()
  assert.deepEqual(
    (await f.settled()).map((run) => run.id),
    [before.id],
  )
})

void test('a render that keeps failing shows as failed, and only saving again retries it', async (t) => {
  const f = await setup(t)
  // A file where the output folder belongs makes publishing impossible.
  writePrivate(join(f.paths.applier, '42/output'), 'in the way')
  await f.start()
  const state = async () => (await f.post('/editor/tracker', {})).jobs[0].letterPdf
  const { version } = await f.post('/editor/editCoverLetter', save(f.draft.version, 'Text.'))
  assert.equal(await state(), 'pending')
  const [run] = await f.settled()
  assert.equal(run.status, 'failed')
  // Nor does the next launch try the same again.
  await f.start()
  assert.equal(await state(), 'failed')
  assert.equal((await f.letterRuns()).length, 1)
  rmSync(join(f.paths.applier, '42/output'))
  await f.post('/editor/editCoverLetter', save(version, 'Text.'))
  assert.equal(await state(), 'pending')
  await f.ready()
  assert.equal(await state(), 'ready')
  await f.settled()
  // A file lost later is no longer being rendered, and the next launch replaces it.
  writeFileSync(f.pdf, 'damaged')
  assert.equal(await state(), 'failed')
  await f.start()
  await f.ready()
})

void test('unchecking stops the render and rechecking the same revision makes it', async (t) => {
  const f = await setup(t)
  await f.start('1s')
  const check = async (completed: string[]) =>
    f.post('/editor/tracker/change', {
      jobId: '42',
      version: (await f.row()).version,
      patch: { completed },
    })
  await f.post('/editor/editCoverLetter', save(f.draft.version, 'Checked twice.'))
  await check([])
  await f.hurry()
  await f.settled()
  assert.equal(existsSync(f.pdf), false)
  await check(['letter'])
  await f.ready()
})

void test('the tracker still loads when the run history cannot be read', async () => {
  const jobs = [{ id: '42', letterPdf: 'pending' }] as Parameters<typeof letterPdfStates>[0]
  const warnings: unknown[] = []
  const logger = { warn: (...args: unknown[]) => warnings.push(args) }
  const broken = { listRuns: () => Promise.reject(new Error('locked')) }
  assert.equal(await letterPdfStates(jobs, broken, logger as never), jobs)
  assert.match(String(warnings), /history could not be read.*locked/)
})

void test('a letter is dated as its region writes it', () => {
  const date = new Date('2026-12-07T12:00:00Z')
  assert.equal(letterDate(date, 'US'), 'December 7, 2026')
  assert.equal(letterDate(date, 'EU'), '07 December 2026')
})

void test('a job told in the chat gets its résumé, letter, PDFs and review', async (t) => {
  const app = await localApp(t)
  const { root, paths, db, runs } = app
  // One assistant is installed, and it leaves its tasks waiting.
  const claude = join(root, 'claude-settings')
  const env = { JOB_APPLIER_CLAUDE_APP: root, CLAUDE_CONFIG_DIR: claude }
  setMachineForTests({ env, home: join(root, 'home'), exists: (path) => path === root })
  t.after(() => setMachineForTests(null))
  // Prints what it is given.
  setEnv(t, { JOB_APPLIER_RENDER_BUN: process.execPath })
  writeJson(join(claude, 'settings.json'), { enabledPlugins: { 'job-applier@job-applier': true } })
  const now = Date.now()
  await db
    .insertInto('jobApplierMainThread')
    .values({
      ...{ id: 1, cursor: 'synthetic', assistant: 'claude', thread: 'synthetic' },
      ...{ wake: 'plugin', boundMs: now, polledMs: now },
    })
    .execute()
  writePrivate(join(root, plainRenderer.path), plainRenderer.code)
  for (const region of ['us', 'eu'] as const)
    await replaceMain(region, resumeBase(bakerReading, region), root)
  await app.start()
  const call = (name: string, input: unknown) =>
    app.request('POST', '/assistant/tools/call', { name, input })
  const tool = async (name: string, input: unknown) => {
    const { status, body } = await call(name, input)
    assert.equal(status, 200, name + JSON.stringify(body) + app.output())
    return body.result
  }
  const refused = async (name: string, input: unknown, why: RegExp) => {
    const { status, body } = await call(name, input)
    assert.ok(status >= 400 && status < 500, `${name} ${status}`)
    assert.match(body.message, why)
  }

  // An unknown job is refused before anything starts, and the refusal names the tool.
  const none = { id: '43', region: 'US', version: '', contextHash: '', replace: false }
  await refused('startApplicationReview', { jobId: '43', source: 'manual' }, /addJob/)
  for (const document of ['resume', 'letter'])
    await refused('startDocumentGeneration', { ...none, document }, /addJob/)
  await refused('forkResume', { jobId: '43' }, /addJob/)
  await refused('exportLetterPdf', { jobId: '43' }, /addJob/)
  assert.deepEqual(await runs.listRuns({ workflowName: 'reviewApplication' }), [])

  const told = bakerJob
  const { jobId, ...added } = await tool('addJob', told)
  assert.deepEqual(added, { created: true, posting: 'saved', region: 'EU', coverLetter: false })
  const again = { ...told, title: ' head  baker', company: 'zorblatt & co' }
  const same = { jobId, created: false, posting: 'kept', region: 'EU', coverLetter: false }
  assert.deepEqual(await tool('addJob', told), same)
  assert.equal((await tool('addJob', again)).jobId, jobId)
  const row = async () => {
    const { jobs } = await tool('readJobTracker', {})
    assert.equal(jobs.length, 1)
    return jobs[0]
  }
  const { url, source, location, downloaded, cover } = await row()
  assert.deepEqual(
    { url, source, location, downloaded, cover },
    {
      url: '',
      source: 'Added by you',
      location: told.location,
      downloaded: true,
      cover: 'unknown',
    },
  )

  const { resume } = await tool('forkResume', { jobId })
  assert.deepEqual([resume.region, resume.inEditor], ['EU', true])
  const key = { id: jobId, region: 'EU' }
  const review = { jobId, source: 'manual' }
  const prepared = async () => {
    const { runId, ...rest } = await tool('startApplicationReview', review)
    const run = await until('the review', async () => {
      const now = await tool('getJobApplierRun', { runId })
      assert.notEqual(now.status, 'failed', JSON.stringify(now))
      return now.waitingForReview && now
    })
    return { runId, run, ...rest }
  }
  const reviews = async () =>
    (await tool('readActionItems', {})).items.filter(({ kind }: { kind: string }) =>
      kind.startsWith('approval'),
    )
  const approvals = async () => (await reviews()).map(({ focus }: { focus: string }) => focus)
  // Answers the next task, as a worker of the assistant would.
  const queue = taskQueue(db)
  const tasks = () =>
    db
      .selectFrom('jobApplierAssistantTasks')
      .select('taskId')
      .where('state', '=', 'waiting')
      // Asked in between, whenever a posting was saved.
      .where('prompt', 'not like', '%decide who the person hired%')
  const answerNext = async (answer: (prompt: string) => object, about = '') => {
    const task = await until('a task ' + about, () =>
      tasks()
        .where('prompt', 'like', '%' + about + '%')
        .executeTakeFirst(),
    )
    const { prompt, claimToken } = (await queue.claim(task.taskId, 'worker'))!
    await queue.submit(task.taskId, claimToken, JSON.stringify(answer(prompt)))
  }
  // A résumé of its own has the job's requirements read, and then checked against them, once.
  const reading = async () => (await tool('readRequirementExtraction', { jobId })).state
  const read = () => answerNext(() => bakerRequirements, 'Extract every hiring')
  await until('the reading', async () => (await reading()) === 'working')
  await read()
  await until('the requirements', async () => (await reading()) === 'done')
  const missing = [1, 2].map((number) => ({
    ...{ number, status: 'missing', reason: 'Not shown.', quotes: [] },
  }))
  await answerNext(() => ({ findings: missing }), 'Review the entire supplied document')
  const checked = await until('the check', async () => {
    const { review } = await app.post('/editor/assessment/read', { jobId, document: 'eu' })
    return !review.pending && review
  })
  assert.deepEqual(checked.findings, missing)
  assert.equal(checked.version, (await tool('readResumePlan', key)).version)
  // One prepared application for each job. The same documents keep it, and others replace it.
  const plain = await prepared()
  assert.match(plain.note, /untailored/)
  const { version: revision, contextHash } = await tool('readResumePlan', key)
  const start = { ...key, version: revision, contextHash, document: 'resume', replace: true }
  const tailoring = await tool('startDocumentGeneration', start)
  // Nothing is prepared, exported as finished or decided while a document is being written.
  await refused('startApplicationReview', review, /résumé .* still being written.*getDocumentGen/)
  const progress = (document: string, runId: string) =>
    tool('getDocumentGeneration', { ...key, document, runId })
  const write = async (answer: object) => {
    await answerNext((prompt) => {
      // Also when a letter exists, it is written from the job's own résumé.
      assert.ok(documentAsked(prompt).resume.includes(bakerLine.after))
      return answer
    })
    await answerNext((prompt) => ({ ...answer, ...judgedMissing(prompt) }))
  }
  const reach = (document: string, runId: string) =>
    until('the proposal', async () => {
      const { step, proposal } = await progress(document, runId)
      if (!proposal) assert.match(step, /^The assistant is [a-z ]+\.$/)
      return proposal
    })
  const waiting = async () =>
    (await tool('readActionItems', {})).items
      .map(({ kind }: { kind: string }) => kind)
      .filter((kind: string) => /^(resume|letter)Draft$/.test(kind))
  const decide = (runId: string) => tool('decideDocumentProposal', { jobId, runId, approve: true })

  const bread = bakerLine.after
  await answerNext(bakerTailored)
  await answerNext(bakerReviewed)
  await reach('resume', tailoring.runId)
  assert.deepEqual(await waiting(), ['resumeDraft'])
  // It is no longer offered for a line that the person rewrote, and is again with the old wording.
  const lines = (await app.post('/editor/getResume', { region: 'eu', jobId })).fields
  const summary = Object.keys(lines).find((field) => lines[field] === bakerLine.before)!
  const rewrite = (...change: string[]) =>
    app.post('/editor/saveResume', { region: 'eu', jobId, changes: { [summary]: change } })
  await rewrite(bakerLine.before, 'Bakes for three hospitals.')
  assert.deepEqual(await waiting(), [])
  assert.deepEqual((await progress('resume', tailoring.runId)).outdated, [summary])
  assert.equal((await decide(tailoring.runId)).state, 'already')
  await rewrite('Bakes for three hospitals.', bakerLine.before)
  await refused('startApplicationReview', review, /waits for the person.*decideDocumentProposal/)
  const pdfs = async () => (await tool('exportResumePdfs', { resume: resume.id })).pdfs[0]
  assert.match((await pdfs()).note, /without its proposal.*decideDocumentProposal/)
  const accepted = await decide(tailoring.runId)
  assert.deepEqual([accepted.state, accepted.changes], ['accepted', [bakerLine]])
  assert.equal((await decide(tailoring.runId)).state, 'already')
  assert.equal((await pdfs()).note, null)
  assert.match(readFileSync(resume.pdf.path, 'utf8'), new RegExp(bread))
  assert.deepEqual(await waiting(), [])

  const early = await prepared()
  assert.deepEqual([early.existing, early.note], [false, null])
  assert.notEqual(early.runId, plain.runId)
  assert.deepEqual(await approvals(), ['run:' + early.runId])
  const repeated = await tool('startApplicationReview', review)
  assert.deepEqual(repeated, { runId: early.runId, existing: true, note: null })

  // A letter needs the form's field, or the person's own request. A form that is read then decides.
  await refused('readLetterOutline', key, /cover letter field/)
  assert.equal((await tool('addJob', { ...told, coverLetter: true })).coverLetter, true)
  assert.equal((await row()).cover, 'allowed')
  await refused('startApplicationReview', review, /needs a cover letter.*readLetterOutline/)
  const outline = await tool('readLetterOutline', key)
  // This posting is worded differently, so what was read before does not count. Each sentence does.
  assert.equal(outline.sections[1].criteria[0], 'We need a head baker for our <new> shop.')
  // A certificate or a language is proved by its name, however short its line is.
  const proof = outline.sections.flatMap((each: { evidence: string[] }) => each.evidence)
  assert.ok(proof.includes('HACCP') || proof.includes('Speaks Spanish'), JSON.stringify(outline))
  await refused('exportLetterPdf', { jobId }, /no cover letter yet/)
  const letter = async (text: string, unread = false) => {
    const { version, contextHash } = await tool('readLetterOutline', key)
    const ask = { ...key, version, contextHash, document: 'letter', replace: true }
    const { runId } = await tool('startDocumentGeneration', ask)
    await refused('startApplicationReview', review, /letter .* still being written/)
    // The writer gets what is read from this posting, not the estimate.
    if (unread) await read()
    await write({ focus: bakerFocus, text })
    const { appliedVersion } = await reach('letter', runId)
    return { runId, inUse: !!appliedVersion, waits: (await progress('letter', runId)).waiting }
  }
  // Someone only opens the empty letter meanwhile. The new one is its text, without a question.
  const { contact } = await letters('open', jobId, { region: 'EU' }, paths)
  assert.equal(contact.phone, '+1 555 0100')
  const plainText = 'Dear team,\n\nI bake, and I would like to bake for you.'
  const first = await letter(plainText, true)
  assert.deepEqual([first.inUse, first.waits, await waiting()], [true, false, []])
  const inEditor = () => app.post('/editor/editCoverLetter', { id: jobId, action: 'open' })
  assert.equal((await inEditor()).text, plainText)
  const answer = { jobId, runId: first.runId, approve: true }
  await refused('decideDocumentProposal', answer, /cover letter needs no answer/)
  // Nobody read it yet, so none of its sentences is approved, not even by the assistant's export.
  assert.equal((await tool('exportLetterPdf', { jobId })).note, null)
  const exports = db.selectFrom('jobApplierDocumentExports').select('document')
  assert.deepEqual(await exports.where('document', '=', 'letter').execute(), [])

  // A letter for a text that is there is suggested beside it, and decided in the editor.
  const settle = async (text?: string) => {
    const { version, generated, text: own } = await inEditor()
    assert.equal(generated.open, true)
    const change = { action: 'save', version, text: text ?? own, run: generated.run, open: false }
    const at = { jobId, document: 'letter', region: 'eu', run: generated.run }
    const markup = await app.post('/editor/annotations', at)
    const kind = text ? 'accept' : 'reject'
    const entry = {
      id: generated.run,
      kind,
      thread: 'letter:1',
      before: own,
      after: generated.text,
    }
    await app.post('/editor/annotations', {
      ...at,
      save: { version: markup.version, snapshot: markup.snapshot, entries: [entry] },
    })
    return app.post('/editor/editCoverLetter', { id: jobId, ...change })
  }
  const text = bakerLetter
  const second = await letter(text)
  assert.deepEqual([second.inUse, second.waits], [false, true])
  assert.deepEqual(await waiting(), ['letterDraft'])
  assert.equal((await inEditor()).text, plainText)
  await refused('startApplicationReview', review, /in the editor.*Cover letter page/)
  await settle(text)
  const done = await progress('letter', second.runId)
  assert.deepEqual([!!done.proposal.appliedVersion, done.waiting], [true, false])
  const pdf = await tool('exportLetterPdf', { jobId })
  assert.deepEqual(pdf, {
    path: join(resume.exportFolder, 'Cover letter.pdf'),
    state: 'written',
    note: null,
  })
  assert.equal(readFileSync(pdf.path, 'utf8'), '%PDF-' + text)
  assert.equal((await tool('exportLetterPdf', { jobId })).state, 'kept')

  // The saved letter goes into a new prepared application, and the one without it is over.
  // Two calls at one moment make one.
  const [{ runId, run }, twin] = await Promise.all([prepared(), prepared()])
  assert.equal(twin.runId, runId)
  assert.notEqual(runId, early.runId)
  assert.equal(run.review.jobId, jobId)
  assert.ok(existsSync(resume.pdf.path))
  assert.deepEqual(await approvals(), ['run:' + runId])
  const { resumeSha256 } = early.run.review
  const late = { runId: early.runId, approve: true, resumeSha256 }
  await refused('decideApplicationReview', late, /not awaiting/)
  assert.equal((await tool('getJobApplierRun', { runId: early.runId })).status, 'cancelled')
  // A newer letter beside the saved one is listed, and the export says that it waits.
  await letter('Dear team,\n\nI bake bread, and I would run your shop.')
  assert.deepEqual(await waiting(), ['letterDraft'])
  assert.match(
    (await tool('exportLetterPdf', { jobId })).note,
    /without the newer one.*Cover letter page/,
  )
  const yes = { runId, approve: true, resumeSha256: run.review.resumeSha256 }
  assert.deepEqual(await reviews(), [])
  await refused('decideApplicationReview', yes, /cover letter .*Cover letter page/)
  const held = await tool('getJobApplierRun', { runId })
  assert.deepEqual([held.status, held.waitingForReview], ['suspended', false])
  assert.match(held.outdated, /Cover letter page/)
  // They keep their own text.
  await settle()
  assert.equal((await tool('startApplicationReview', review)).runId, runId)
  const [ready] = await reviews()
  assert.deepEqual(
    [ready.text, ready.title, ready.company],
    [
      'A prepared application waits for your yes or no. Tell the main chat.',
      told.title,
      told.company,
    ],
  )
  // Once another letter is in use, the application must be prepared again.
  const other = 'Dear team,\n\nI run a bakery, and I would run your shop.'
  await letter(other)
  await settle(other)
  const [outdated, ...others] = await reviews()
  assert.deepEqual([outdated.kind, others], ['approvalOutdated', []])
  assert.match(outdated.reason, /changed after.*startApplicationReview/)
  await refused('decideApplicationReview', yes, /changed after.*startApplicationReview/)
  const renewed = await prepared()
  assert.notEqual(renewed.runId, runId)
  assert.deepEqual(await approvals(), ['run:' + renewed.runId])
  await tool('decideApplicationReview', { ...yes, runId: renewed.runId })
  await until('the approval', async () => {
    const { output } = await tool('getJobApplierRun', { runId: renewed.runId })
    return output?.outcome === 'reviewed'
  })
  // The yes ticks both steps, and a form gets exactly the two documents that were approved.
  assert.deepEqual((await row()).completed, ['resume', 'letter'])
  const upload = {
    fields: ['Résumé/CV', 'Cover letter'].map((label, i) => ({
      ...{ label, kind: 'file', fieldId: String(i), acceptsLetter: i === 1 },
    })),
  } as Parameters<typeof planFields>[0]
  const documents = async () => {
    const { dataJson } = await db
      .selectFrom('jobApplierApplications')
      .select('dataJson')
      .where('jobId', '=', jobId)
      .executeTakeFirstOrThrow()
    return documentStates(jobId, JSON.parse(dataJson), paths)
  }
  const { title, company } = told
  const asked = { jobId, title, company, application: 'https://example.org/apply', answers: [] }
  const plans = planFields(upload, asked, await documents(), paths)
  const attached = []
  for (const plan of plans.values()) attached.push(Assignment.parse(await plan()).file!)
  assert.equal(attached.length, 2)
  assert.match(readFileSync(attached[1], 'utf8'), /I run a bakery/)
  // A letter that changed after the yes is not attached, and the person hears why.
  const later = 'Dear team,\n\nI run two bakeries, and I would run your shop.'
  await letter(later)
  await settle(later)
  const since = await documents()
  assert.deepEqual([since.resume, since.letter], ['ready', 'changed'])
  assert.equal(withheldDocument(upload, since), 'documentChanged')
  assert.deepEqual([...planFields(upload, asked, since, paths).keys()], [1])

  // What was said and what each text was made from can still be read, also of the texts replaced.
  const day = 86_400_000
  const began = 1_700_000_000_000
  const older = [
    // Older files are named by nanoseconds.
    [began + '000000-abc123', 'The first letter.'],
    [began + 60_000 + '-a', 'The first letter, half ty'],
    [began + 120_000 + '-b', 'The first letter, half typed.'],
    [began + day + '-c', 'What the first day ended with.'],
    [began + day + 60_000 + '-d', 'A second d'],
    [began + 2 * day + '-e', 'What the first day ended with.'],
  ]
  for (const [name, each] of older)
    writePrivate(
      join(applicationFolder(jobId, paths), 'letter-history', name + '.json'),
      JSON.stringify({ text: each }),
    )
  const post = (route: string, input: object) => app.request('POST', route, { jobId, ...input })
  const { review: about, versions, frozen } = (await post('/editor/submission', {})).body
  assert.equal(frozen, false)
  const answers = about.comments.letter.history.map(({ state, after }: z.infer<typeof Comment>) => [
    state,
    after,
  ])
  assert.deepEqual(
    answers.map(([state]: string[]) => state),
    // What they decided on the changes, newest first, and the last letter as a whole.
    ['accepted', 'accepted', 'rejected', 'accepted', 'accepted'],
  )
  assert.equal(answers[3][1], text)
  const [line] = about.comments.resume.history
  assert.deepEqual(
    [line.state, line.before, line.after, line.reason, line.author],
    ['accepted', bakerLine.before, bakerLine.after, 'Shows the lead.', 'assistant'],
  )
  assert.equal(about.letterFrom.generated, true)
  assert.ok(about.letterFrom.requirements.length)
  const earlier = async (document: 'resume' | 'letter', id: string) =>
    (await post('/editor/submission/version', { document, region: 'eu', id })).body.content
  assert.equal(await earlier('letter', versions.letter[0].id), plainText)
  // Of the autosaves, only what each stretch of editing ended with, and each text once.
  assert.deepEqual(versions.letter.slice(1), [
    { id: began + 2 * day + '-e.json', atMs: began + 2 * day },
    { id: began + '000000-abc123.json', atMs: began },
  ])
  assert.equal(await earlier('letter', began + 60_000 + '-a.json'), older[1][1])
  assert.match(await earlier('resume', versions.resume[0].id), new RegExp(bakerLine.before))
  assert.equal(await earlier('resume', '../draft.json'), undefined)

  const fields = [{ label: 'Portfolio', kind: 'file', required: false }]
  await captureSubmissionForm(
    localSheetStore(db, undefined, paths),
    CaptureInput.parse({ jobId, capture: { url: 'https://example.org/apply', fields } }),
    paths,
  )
  assert.equal((await row()).cover, 'unavailable')
  await refused('readLetterOutline', key, /cover letter field/)

  // A link given later belongs to the same job. A page saved from the site is never replaced.
  const link = 'https://jobs.example.org/baker'
  assert.equal((await tool('addJob', { ...told, url: link })).jobId, jobId)
  assert.equal((await row()).url, link)
  const work = 'Work on bread. '.repeat(25)
  const page = { url: link + '/2', title: 'Cook', header: 'Example\nCook', html: work, body: work }
  const saved = await archiveOpportunity(page, paths)
  const cook = { title: 'Cook', company: 'Example', posting: 'x'.repeat(50), url: page.url }
  const kept = await tool('addJob', cook)
  assert.deepEqual([kept.jobId, kept.posting], [saved.jobId, 'kept'])
  await refused('addJob', { ...cook, title: 'Waiter' }, /tracked as Cook at Example/)
})
