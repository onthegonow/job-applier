import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { assessment, requestAssessment } from '../../src/job-applier/assessment.js'
import { status } from '../../src/job-applier/codex-queue.js'
import { localSheetStore } from '../../src/job-applier/local-sheet-store.js'
import { importJobs, updateTracker } from '../../src/job-applier/tracker.js'
import { jobApplierPaths } from '../../src/job-applier/storage.js'
import { chooseAssistant } from '../../src/providers/settings.js'
import { answerAsWorker, app, mac, type Installed } from './setup-machine.test.js'

const key = { jobId: '42', document: 'letter' as const }
const draft = {
  ...key,
  text: 'I led two teams.',
  criteria: [{ text: 'Leadership', quote: 'Lead two teams.', group: 'core' as const }],
}
const answer = {
  findings: [{ number: 1, status: 'covered', reason: 'Direct.', quotes: ['I led two teams.'] }],
}

async function reviewing(t: TestContext, installed: Installed) {
  const computer = mac(t, installed)
  const path = 'archive/42/post.html'
  const { opportunities } = jobApplierPaths()
  mkdirSync(join(opportunities, 'archive/42'), { recursive: true })
  writeFileSync(join(opportunities, path), '<article>Lead two teams.</article>')
  const versions = [{ path, saved: '2026-01-01' }]
  const job = { company: 'Example', title: 'Lead', url: 'https://example.org/', versions }
  writeFileSync(join(opportunities, 'jobs.json'), JSON.stringify({ '42': job }))
  const running = await app(t)
  await importJobs(running.db)
  const rows = () =>
    running.db
      .selectFrom('jobApplierCodexRuns')
      .select(['requestId', 'kind', 'state', 'reason'])
      .where('kind', '=', 'review')
      .execute()
  const request = () => running.run('requestDocumentAssessment', draft)
  const now = () => assessment(key)!
  const state = () => status(running.db, { jobId: '42', requestId: now().revision })
  return { ...computer, ...running, rows, request, now, state }
}

void test('ChatGPT reviews a document as a text task', async (t) => {
  const { plan, prompts, request, settled, now, state, db } = await reviewing(t, { chatGpt: true })
  plan({ answer })
  await request()
  await settled()
  assert.equal(now().pending, false)
  assert.equal(now().findings[0].status, 'covered')
  assert.deepEqual([(await state()).state, (await state()).assistant], ['done', 'ChatGPT'])
  assert.equal(prompts().length, 1)
  assert.match(prompts()[0], /I led two teams/)
  const [task] = await db.selectFrom('jobApplierAssistantTasks').selectAll().execute()
  assert.deepEqual([task.prompt, task.answer], [null, null])
})

void test('findings that quote nothing real are repaired once, then refused', async (t) => {
  const { plan, prompts, request, settled, now, state } = await reviewing(t, { chatGpt: true })
  plan({ answer: { findings: [{ ...answer.findings[0], quotes: ['Invented'] }] } })
  await request()
  await settled()
  assert.equal(prompts().length, 2)
  assert.equal(now().pending, true)
  assert.deepEqual([(await state()).state, (await state()).reason], ['blocked', 'invalid_output'])
})

const later = Math.floor(Date.now() / 1000) + 3600
for (const [reason, info] of [
  ['signed_out', 'unauthorized'],
  ['quota', 'usageLimitExceeded'],
])
  void test(`${reason} leaves the review blocked with its reason, and it can be asked again`, async (t) => {
    const { plan, request, settled, state, now, started } = await reviewing(t, {
      chatGpt: true,
      claude: true,
    })
    chooseAssistant('codex')
    plan({ error: { message: 'x', codexErrorInfo: info }, resetsAt: later })
    await request()
    await settled()
    const view = await state()
    assert.deepEqual([view.state, view.reason, view.assistant], ['blocked', reason, 'ChatGPT'])
    assert.equal(view.resumeAt, reason === 'quota' ? later * 1000 : undefined)
    assert.ok(started().every((line) => line.includes('codex')))
    plan({ answer })
    await request()
    await settled()
    assert.equal(now().pending, false)
  })

void test('a review saved before it was queued is recovered once', async (t) => {
  const { plan, run, start, settled, rows, now, prompts } = await reviewing(t, { chatGpt: true })
  plan({ answer })
  await requestAssessment(draft, undefined, 'background')
  assert.deepEqual(await rows(), [])
  await run('startSavedRequests', null)
  assert.equal((await rows()).length, 1)
  await run('startSavedRequests', null)
  assert.equal((await rows()).length, 1)
  // The schedule leaves a request alone for its first 15 seconds.
  assert.equal((await rows())[0].requestId, now().revision)
  const ticket = { jobId: '42', requestId: now().revision }
  await start('dispatchCodex', ticket)
  await settled()
  await run('startSavedRequests', null)
  await settled()
  assert.equal(prompts().length, 1)
  assert.equal(now().pending, false)
})

void test('a review that an agent asked for itself is never queued', async (t) => {
  const { run, rows } = await reviewing(t, { chatGpt: true })
  await requestAssessment(draft)
  await run('startSavedRequests', null)
  assert.deepEqual(await rows(), [])
})

void test('a replaced review is never revived', async (t) => {
  const { db, plan, run, request, settled, rows, now } = await reviewing(t, { chatGpt: true })
  plan({ answer: { findings: [] } })
  await request()
  await settled()
  const first = now().revision
  await requestAssessment({ ...draft, text: 'I led two teams well.' }, undefined, 'background')
  await run('startSavedRequests', null)
  await run('startSavedRequests', null)
  const saved = await rows()
  assert.equal(saved.length, 2)
  assert.equal((await status(db, { jobId: '42', requestId: first })).state, 'cancelled')
})

void test('mail, LinkedIn and forms are refused with Claude, and start nothing', async (t) => {
  const { run, started, db, plan } = await reviewing(t, { chatGpt: true, claude: true })
  plan({ answer: {} })
  const refused = /not available with Claude yet/
  chooseAssistant('claude')
  const { version = 0 } =
    (await db
      .selectFrom('jobApplierApplications')
      .select('version')
      .where('jobId', '=', '42')
      .executeTakeFirst()) ?? {}
  await assert.rejects(
    run('changeJobTracker', { jobId: '42', version, request: 'capture' }),
    refused,
  )
  await assert.rejects(run('manageOutreach', { jobId: '42', action: 'find' }), refused)
  await assert.rejects(run('reserveOutreachBrowser', { runId: 'run' }), refused)
  assert.deepEqual(await run('runOutreachBatch', { mode: 'recover' }), { processed: false })
  await run('pollInbox', null)
  await run('changeJobTracker', { jobId: '42', version, patch: { selected: true } })
  assert.deepEqual(await db.selectFrom('jobApplierCodexRuns').selectAll().execute(), [])
  assert.deepEqual(started(), [])
})

void test(
  'choosing Claude moves reviews there, and a queued one stays where it began',
  { timeout: 60_000 },
  async (t) => {
    const { request, queue, now, state, started, run } = await reviewing(t, {
      chatGpt: true,
      claude: true,
    })
    chooseAssistant('claude')
    await request()
    const task = await answerAsWorker(queue, answer)
    assert.equal(task.result, 'accepted')
    chooseAssistant('codex')
    const turn = { jobId: '42', requestId: now().revision, attempt: 1 }
    assert.equal(
      ((await run('chooseReviewAssistant', turn)) as { provider: string }).provider,
      'claude',
    )
    while ((await state()).state !== 'done') await new Promise((r) => setTimeout(r, 50))
    assert.equal(now().pending, false)
    assert.equal((await state()).assistant, 'Claude')
    assert.deepEqual(started(), [])
  },
)

void test('a browser request queued before the switch is blocked without starting anything', async (t) => {
  const { db, run, start, settled, started } = await reviewing(t, { chatGpt: true, claude: true })
  const store = localSheetStore(db)
  const { action } = await updateTracker(db, store, { jobId: '42', version: 0, request: 'capture' })
  const ticket = action!
  chooseAssistant('claude')
  await start('dispatchCodex', ticket)
  await settled()
  const { state, reason } = await status(db, ticket)
  assert.deepEqual([state, reason], ['blocked', 'unsupported'])
  await run('startSavedRequests', null)
  assert.deepEqual(started(), [])
})

void test('an app removed while a review waits is named, and the other is not used', async (t) => {
  const { install, request, settled, state, plan } = await reviewing(t, {
    chatGpt: true,
    claude: true,
  })
  plan({ answer })
  chooseAssistant('codex')
  const asked = request()
  install({ chatGpt: false })
  await asked.catch(() => {})
  await settled()
  const view = await state()
  assert.deepEqual([view.state, view.reason], ['blocked', 'unavailable'])
})

void test('a review that already belongs to a removed app says so and stays there', async (t) => {
  const { install, run, start, settled, state, now, started } = await reviewing(t, {
    chatGpt: true,
    claude: true,
  })
  chooseAssistant('codex')
  await requestAssessment(draft, undefined, 'background')
  await run('chooseReviewAssistant', { jobId: '42', requestId: now().revision, attempt: 1 })
  chooseAssistant('claude')
  install({ chatGpt: false })
  await run('startSavedRequests', null)
  await start('dispatchCodex', { jobId: '42', requestId: now().revision })
  await settled()
  const view = await state()
  assert.deepEqual([view.state, view.reason, view.assistant], ['blocked', 'unavailable', 'ChatGPT'])
  assert.deepEqual(started(), [])
})
