import assert from 'node:assert/strict'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { CaptureInput } from '../../src/functions/forms/forms.schemas.js'
import { captureSubmissionForm } from '../../src/job-applier/forms.js'
import { letterPdfStates } from '../../src/job-applier/letter-pdf.js'
import { letterPdfStatus, letters } from '../../src/job-applier/letters.js'
import { localSheetStore } from '../../src/job-applier/local-sheet-store.js'
import { digest, writeJson, writePrivate } from '../../src/job-applier/storage.js'
import { importJobs, readTracker } from '../../src/job-applier/tracker.js'
import { liveApp, until } from '../lib/fixtures/live-app.js'

async function setup(t: TestContext, completed = ['letter']) {
  const app = await liveApp()
  t.after(app.close)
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
    draft,
    letterRuns,
    pdf: join(paths.applier, '42/output/pdf/Example-Person-Cover-Letter.pdf'),
    ready: () => until('the PDF', async () => letterPdfStatus('42', paths) === 'ready'),
    settled: () =>
      until('settled runs', async () => {
        const all = await letterRuns()
        return all.length > 0 && all.every((run) => run.status !== 'running') && all
      }),
    row: async () => (await readTracker(db, store, paths)).jobs[0],
  }
}
const save = (version: string, text: string) => ({ id: '42', action: 'save', version, text })

void test('autosaves settle into one published PDF of the last revision', async (t) => {
  const f = await setup(t)
  const { post } = await f.start()
  let { version } = f.draft
  for (const text of ['One', 'One two', 'One two three'])
    version = (await post('/editor/editCoverLetter', save(version, text))).version
  await f.ready()
  const runs = await f.settled()
  assert.deepEqual(runs.map((run) => (run.output as { state: string }).state).sort(), [
    'ready',
    'skipped',
    'skipped',
  ])
  assert.equal(readFileSync(f.pdf).subarray(0, 5).toString(), '%PDF-')
  assert.equal((await post('/editor/tracker', {})).jobs[0].letterPdf, 'ready')
})

void test('a crash between the save and the workflow start is finished at the next launch', async (t) => {
  const f = await setup(t)
  const doomed = await f.start('refreshLetterPdf')
  await assert.rejects(
    doomed.post('/editor/editCoverLetter', save(f.draft.version, 'Saved, then the app died.')),
  )
  await until('the crash', async () => doomed.exited() === 'SIGKILL')
  assert.equal((await letters('open', '42', {}, f.paths)).text, 'Saved, then the app died.')
  assert.deepEqual(await f.letterRuns(), [])
  assert.equal(existsSync(f.pdf), false)
  await f.start()
  await f.ready()
  assert.equal((await f.settled()).length, 1)
})

void test('completing the letter step survives the same crash', async (t) => {
  const f = await setup(t, [])
  await letters('save', '42', { version: f.draft.version, text: 'Finished letter.' }, f.paths)
  const doomed = await f.start('refreshLetterPdf')
  const { version } = await f.row()
  await assert.rejects(
    doomed.post('/editor/tracker/change', {
      jobId: '42',
      version,
      patch: { completed: ['letter'] },
    }),
  )
  assert.deepEqual((await f.row()).completed, ['letter'])
  assert.deepEqual(await f.letterRuns(), [])
  await f.start()
  await f.ready()
})

void test('a run that started before the crash is resumed, not started again', async (t) => {
  const f = await setup(t)
  const { post } = await f.start()
  await post('/editor/editCoverLetter', save(f.draft.version, 'Killed while settling.'))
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

void test('queued and failed records from the old version are rendered at the first launch', async (t) => {
  for (const state of ['queued', 'failed']) {
    const f = await setup(t)
    const { version } = await letters(
      'save',
      '42',
      { version: f.draft.version, text: 'Waiting since the last version.' },
      f.paths,
    )
    writeJson(join(f.paths.local, 'applications/42/letter-pdf-task.json'), {
      version,
      state,
      at: Date.now(),
    })
    await f.start()
    await f.ready()
  }
})

void test('a render that keeps failing shows as failed, and saving again retries it', async (t) => {
  const f = await setup(t)
  // A file where the output folder belongs makes publishing impossible.
  writePrivate(join(f.paths.applier, '42/output'), 'in the way')
  const { post } = await f.start()
  const state = async () => (await post('/editor/tracker', {})).jobs[0].letterPdf
  const { version } = await post('/editor/editCoverLetter', save(f.draft.version, 'Text.'))
  assert.equal(await state(), 'pending')
  const [run] = await f.settled()
  assert.equal(run.status, 'failed')
  assert.equal(await state(), 'failed')
  rmSync(join(f.paths.applier, '42/output'))
  await post('/editor/editCoverLetter', save(version, 'Text.'))
  assert.equal(await state(), 'pending')
  await f.ready()
  assert.equal(await state(), 'ready')
  // A file lost later is no longer being rendered, and the next launch replaces it.
  writeFileSync(f.pdf, 'damaged')
  assert.equal(await state(), 'failed')
  await f.start()
  await f.ready()
})

void test('a permanent failure is started once across three launches', async (t) => {
  const f = await setup(t)
  writePrivate(join(f.paths.applier, '42/output'), 'in the way')
  await letters('save', '42', { version: f.draft.version, text: 'Never fits.' }, f.paths)
  await f.start()
  await f.settled()
  for (let launch = 0; launch < 2; launch++) {
    const { post } = await f.start()
    assert.equal((await post('/editor/tracker', {})).jobs[0].letterPdf, 'failed')
  }
  assert.equal((await f.letterRuns()).length, 1)
})

void test('unchecking stops the render and rechecking the same revision makes it', async (t) => {
  const f = await setup(t)
  const { post } = await f.start()
  const check = async (completed: string[]) =>
    post('/editor/tracker/change', {
      jobId: '42',
      version: (await f.row()).version,
      patch: { completed },
    })
  await post('/editor/editCoverLetter', save(f.draft.version, 'Checked twice.'))
  await check([])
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
