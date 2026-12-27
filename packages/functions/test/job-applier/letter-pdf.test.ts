import assert from 'node:assert/strict'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { CaptureInput } from '../../src/functions/forms/forms.schemas.js'
import { replaceMain } from '../../src/job-applier/drafts.js'
import { captureSubmissionForm } from '../../src/job-applier/forms.js'
import { letterPdfStates } from '../../src/job-applier/letter-pdf.js'
import { letterPdfStatus, letters } from '../../src/job-applier/letters.js'
import { resumeBase } from '../../src/job-applier/resume-base.js'
import { localSheetStore } from '../../src/job-applier/local-sheet-store.js'
import { archiveOpportunity } from '../../src/job-applier/scout.js'
import { digest, writeJson, writePrivate } from '../../src/job-applier/storage.js'
import { importJobs, readTracker } from '../../src/job-applier/tracker.js'
import { setMachineForTests } from '../../src/providers/detect.js'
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

void test('a render that keeps failing shows as failed, and saving again retries it', async (t) => {
  const f = await setup(t)
  // A file where the output folder belongs makes publishing impossible.
  writePrivate(join(f.paths.applier, '42/output'), 'in the way')
  await f.start()
  const state = async () => (await f.post('/editor/tracker', {})).jobs[0].letterPdf
  const { version } = await f.post('/editor/editCoverLetter', save(f.draft.version, 'Text.'))
  assert.equal(await state(), 'pending')
  const [run] = await f.settled()
  assert.equal(run.status, 'failed')
  assert.equal(await state(), 'failed')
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

void test('a permanent failure is not started again at the next launch', async (t) => {
  const f = await setup(t)
  writePrivate(join(f.paths.applier, '42/output'), 'in the way')
  await letters('save', '42', { version: f.draft.version, text: 'Never fits.' }, f.paths)
  await f.start()
  await f.settled()
  await f.start()
  assert.equal((await f.post('/editor/tracker', {})).jobs[0].letterPdf, 'failed')
  assert.equal((await f.letterRuns()).length, 1)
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

void test('a job told in the chat gets its résumé, letter, PDFs and review', async (t) => {
  const app = await localApp(t)
  const { root, paths, db, runs } = app
  // One assistant is installed, and it leaves its tasks waiting.
  const env = { JOB_APPLIER_CLAUDE_APP: root }
  setMachineForTests({ env, home: join(root, 'home'), exists: (path) => path === root })
  t.after(() => setMachineForTests(null))
  // Prints what it is given.
  setEnv(t, { JOB_APPLIER_RENDER_BUN: process.execPath })
  writePrivate(
    join(root, 'packages/functions/src/job-applier/pdf-renderer.ts'),
    `const { html, draft } = await Bun.stdin.json()
process.stdout.write('%PDF-' + (html ?? draft.text))`,
  )
  const main = {
    ...{ name: 'Sam Example', headline: 'Baker', summary: ['Bakes bread for hospitals.'] },
    contacts: [{ kind: 'email' as const, text: 'sam@example.org' }],
    sections: [{ heading: 'Skills', text: [], bullets: ['Runs a bakery'], entries: [] }],
  }
  for (const region of ['us', 'eu'] as const)
    await replaceMain(region, resumeBase(main, region), root)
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

  const told = {
    ...{ title: 'Head Baker', company: 'Zorblatt & Co', location: 'Berlin, Germany' },
    posting: 'We need a head baker for our <new> shop. You lead a team of five.\n- Early shifts',
  }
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
  const { version: revision, contextHash } = await tool('readResumePlan', key)
  const start = { ...key, version: revision, contextHash, document: 'resume', replace: true }
  assert.ok((await tool('startDocumentGeneration', start)).runId)

  // A letter needs the form's field, or the person's own request. A form that is read then decides.
  await refused('readLetterOutline', key, /cover letter field/)
  assert.equal((await tool('addJob', { ...told, coverLetter: true })).coverLetter, true)
  assert.equal((await row()).cover, 'allowed')
  const outline = await tool('readLetterOutline', key)
  // Each sentence counts, as a few sentences have no list of requirements.
  assert.equal(outline.sections[1].criteria[0], 'We need a head baker for our <new> shop.')
  const ask = { ...key, version: outline.version, contextHash: outline.contextHash }
  assert.ok(
    (await tool('startDocumentGeneration', { ...ask, document: 'letter', replace: false })).runId,
  )
  await refused('exportLetterPdf', { jobId }, /no cover letter yet/)
  const { version } = await letters('open', jobId, { region: 'EU' }, paths)
  await letters('save', jobId, { version, text: 'Dear team, I bake.' }, paths)
  const pdf = await tool('exportLetterPdf', { jobId })
  assert.deepEqual(pdf, {
    path: join(resume.exportFolder, 'Cover letter.pdf'),
    state: 'written',
    note: null,
  })
  assert.equal(readFileSync(pdf.path, 'utf8'), '%PDF-Dear team, I bake.')
  assert.equal((await tool('exportLetterPdf', { jobId })).state, 'kept')

  const { runId } = await tool('startApplicationReview', { jobId, source: 'manual' })
  const run = await until('the review', async () => {
    const now = await tool('getJobApplierRun', { runId })
    assert.notEqual(now.status, 'failed', JSON.stringify(now))
    return now.waitingForReview && now
  })
  assert.equal(run.review.jobId, jobId)
  assert.ok(existsSync(resume.pdf.path))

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
  const text = 'Work on bread. '.repeat(25)
  const page = { url: link + '/2', title: 'Cook', header: 'Example\nCook', html: text, body: text }
  const saved = await archiveOpportunity(page, paths)
  const cook = { title: 'Cook', company: 'Example', posting: 'x'.repeat(50), url: page.url }
  const kept = await tool('addJob', cook)
  assert.deepEqual([kept.jobId, kept.posting], [saved.jobId, 'kept'])
  await refused('addJob', { ...cook, title: 'Waiter' }, /tracked as Cook at Example/)
})
