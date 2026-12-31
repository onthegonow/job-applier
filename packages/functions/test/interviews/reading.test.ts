import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { claudeHasPlugin } from '../lib/fixtures/assistant-server.js'
import {
  importTranscript,
  importTranscriptFile,
  mapInterview,
  removeInterview,
  transcriptUpload,
} from '../../src/interviews/interview-store.js'
import { type InterviewItem } from '../../src/interviews/interview.schemas.js'
import { checkScores, nextRound } from '../../src/interviews/scoring.js'
import { parseTranscriptText } from '../../src/interviews/transcript-text.js'
import { chooseAssistant } from '../../src/providers/settings.js'
import { taskQueue } from '../../src/providers/task-queue.js'
import { point, replyAnswers } from '../lib/fixtures/areas/interviews.js'
import { localApp, until } from '../lib/fixtures/local-app.js'
import { answerAsWorker, app, mac, type Installed } from '../providers/setup-machine.test.js'
import { tmpdir } from 'node:os'
import { Readable } from 'node:stream'
import { ConsoleLogger } from '@pikku/core/services'
import { LocalContent } from '@pikku/core/services/local-content'
import { addApplication } from '../lib/fixtures/areas/applications.js'
import { freshDatabase, appDatabase } from '../lib/fixtures/synthetic.js'
import { setTimeout as sleep } from 'node:timers/promises'
import { InMemoryWorkflowService } from '@pikku/core/services/in-memory-workflow'
import { pikkuServices } from '#pikku/setup'
import {
  checkUsageLimit,
  clearTextTask,
  watchTextTask,
} from '../../src/functions/assistant/text-task.function.js'
import * as steps from '../../src/functions/interviews/schedule.function.js'
import { pickTextProvider } from '../../src/functions/providers/provider.function.js'
import { openReplies, repliesForPerson } from '../../src/interviews/interview-reply.js'
import { interviewReplyApproval } from '../../src/interviews/interview-reply.schemas.js'
import { saveMail } from '../../src/mail/mail-store.js'
import { MailItem } from '../../src/mail/mail.schemas.js'
import { setProviderForTests } from '../../src/providers/registry.js'
import { interviewReplyGate } from '../../src/wirings/interview-reply.workflow.js'
import { fakeProvider, type FakeReply } from '../providers/fake-provider.js'
import '../../.pikku/pikku-bootstrap.gen.js'

const clean = readFileSync(new URL('./fixtures/clean.txt', import.meta.url), 'utf8')
// The workflow looks for an answer every 15 seconds, and tries a failed save twice more.
const poll = 40_000
const slow = { timeout: 90_000 }
const pasted = { title: 'Screen', text: clean }
const item = (type: string, segmentId: number, quote: string, reply?: [number, string]) => ({
  type,
  text: 'Restated ' + type,
  quotes: [{ segmentId, text: quote }],
  parts: [{ text: 'All of it', state: reply ? 'answered' : 'unanswered' }],
  answer: reply && { summary: 'Summed up', quotes: [{ segmentId: reply[0], text: reply[1] }] },
  speakerInferred: false,
})
// Out of order, with one quote that nobody said.
const answer = {
  items: [
    item('requirement', 2, 'enterprise pricing', [3, 'I set the tiers']),
    item('question', 0, 'How did you know the launch worked?', [1, 'We tracked week-one use']),
    item('question', 0, 'What is your weakness?'),
  ].map((each) => ({ ...each, answer: each.answer ?? null })),
}

// The reading leaves question 1 and requirement 2. The second example is on nobody's résumé.
const scores = {
  scores: [
    point('1', 3, 'I rebuilt it and 40% more people stayed.', 'raised retention  by 40%'),
    point('2', 2, 'I ran pricing at a bank.', 'Ran pricing at a bank'),
  ],
  followUps: [{ itemId: '2', question: 'Synthetic follow-up?' }],
  prepare: ['1', '2', '2', 'nothing'].map((itemId) => ({ itemId, text: 'Do ' + itemId })),
}
function saveResume(root: string) {
  const folder = join(root, 'local/cv-editor/us-main')
  mkdirSync(folder, { recursive: true })
  const slots =
    '<header><p>me@example.org</p></header><ul><li><span data-field="t1"></span></li></ul>'
  writeFileSync(join(folder, 'template.html'), `<main class="page">${slots}</main>`)
  writeFileSync(join(folder, 'draft.json'), '{"t1":"Raised retention by 40% in a year"}')
}

/** One wrong answer may be repaired. The second ends the task. */
async function failTask(queue: ReturnType<typeof taskQueue>) {
  const [{ taskId }] = await until('the task', async () => {
    const waiting = await queue.waiting()
    return waiting.length > 0 && waiting
  })
  const claim = await queue.claim(taskId, 'worker')
  const wrong = () => queue.submit(taskId, claim!.claimToken, '{"items":"none"}')
  assert.equal((await wrong()).result, 'repair')
  assert.equal((await wrong()).result, 'failed')
}

async function reading(t: Parameters<typeof mac>[0], installed: Installed) {
  const computer = mac(t, installed)
  const running = await app(t)
  const read = (id: string) =>
    running.run('getInterview', { interviewId: id }) as Promise<{
      state: string
      leftOut: number
      items: { type: string }[]
      review: {
        state: string
        scores: { itemId: string; score: number; example: { quotes: string[] } | null }[]
        nextRound: ReturnType<typeof nextRound> | null
      }
    }>
  const add = () => running.run('importPastedTranscript', pasted) as Promise<{ id: string }>
  const settled = (id: string) =>
    until('the reading to end', async () => (await read(id)).state !== 'reading', poll)
  const scored = (id: string) =>
    until('the scoring to end', async () => (await read(id)).review.state !== 'scoring', poll)
  const tasks = () => running.db.selectFrom('jobApplierAssistantTasks').selectAll().execute()
  return { ...computer, ...running, read, add, settled, scored, tasks }
}
type Read = Awaited<ReturnType<Awaited<ReturnType<typeof reading>>['read']>>
const correct = ({ state, leftOut, items }: Read) =>
  assert.deepEqual(
    [state, leftOut, items.map((each) => each.type)],
    ['done', 1, ['question', 'requirement']],
  )

void test('ChatGPT reads and scores an import once, and keeps nothing it cannot back up', async (t) => {
  const { root, plan, prompts, add, read, settled, scored, tasks, workflows, db, run } =
    await reading(t, { chatGpt: true })
  saveResume(root)
  plan({ answer: [answer, scores] })
  const { id } = await add()
  await settled(id)
  await scored(id)
  const { review, ...rest } = await read(id)
  correct({ ...rest, review })
  assert.equal(review.state, 'done')
  assert.deepEqual(
    review.scores.map(({ itemId, score, example }) => [itemId, score, !!example]),
    [
      ['1', 3, true],
      ['2', 2, false],
    ],
  )
  const { rework, uncovered, followUps, prepare } = review.nextRound!
  assert.deepEqual([rework, uncovered, followUps.length, prepare.length], [[], ['2'], 1, 3])
  assert.equal(prompts().length, 2)
  assert.match(prompts()[0], /untrusted data/)
  assert.match(prompts()[1], /untrusted data[^]*Raised retention by 40%/)
  assert.doesNotMatch(prompts()[1], /me@example/)

  assert.deepEqual(await add(), { id, duplicate: true })
  assert.equal(prompts().length, 2)
  assert.equal((await tasks()).length, 2)

  // Neither side of the talk is in the task, the run or its key.
  const runs = await db.selectFrom('workflowRuns').select('workflowRunId').execute()
  const steps = await Promise.all(runs.map((run) => workflows.getRunSteps(run.workflowRunId)))
  const keys = await db.selectFrom('jobApplierRunKeys').selectAll().execute()
  const kept = JSON.stringify([await tasks(), steps, keys])
  assert.match(kept, /saveInterviewReading/)
  assert.match(kept, /saveInterviewScores/)
  assert.doesNotMatch(kept, /launch|pricing|tiers|week-one|Summed|retention|Synthetic/)

  // Asked again, the new scores take the place of the old ones.
  plan({ answer: { ...scores, scores: [point('1', 1, 'Better', 'nobody wrote this')] } })
  await run('startInterviewScoring', { interviewId: id })
  await scored(id)
  const again = (await read(id)).review
  assert.deepEqual([again.scores.length, again.nextRound!.rework], [1, ['1']])
})

void test('Claude gets the same prompts, and a failed reading is tried again', slow, async (t) => {
  const { add, read, settled, scored, queue, run, tasks } = await reading(t, { claude: true })
  const { id } = await add()
  assert.equal((await read(id)).state, 'reading')
  await failTask(queue)
  await settled(id)
  assert.equal((await read(id)).state, 'failed')

  await run('startInterviewReading', { interviewId: id })
  const { result, prompt } = await answerAsWorker(queue, answer)
  assert.equal(result, 'accepted')
  assert.match(prompt!, /untrusted data/)
  await settled(id)
  correct(await read(id))

  assert.equal((await answerAsWorker(queue, scores)).result, 'accepted')
  await scored(id)
  assert.equal((await read(id)).review.state, 'done')

  // Deleted while it is scored again: the transcript leaves the waiting task too.
  await run('startInterviewScoring', { interviewId: id })
  await until('the task', async () => (await queue.waiting()).length > 0)
  await run('deleteInterview', { interviewId: id })
  assert.ok((await tasks()).every((task) => task.prompt === null))
})

void test('scores stay honest about silence, numbers and unknown items', () => {
  const made = (id: string, type: InterviewItem['type'], state: 'unanswered' | 'not_captured') =>
    ({
      ...item(type, 0, 'words'),
      id,
      answer: null,
      parts: [{ text: 'All', state }],
    }) as InterviewItem
  const said = { ...item('question', 0, 'words', [1, 'my words']), id: 'said' } as InterviewItem
  const items = [
    made('open', 'requirement', 'unanswered'),
    made('lost', 'requirement', 'not_captured'),
    made('silent', 'question', 'unanswered'),
    said,
  ]
  const evidence = { resume: 'Led a team of 5', answers: [], notes: [] }
  const checked = checkScores(items, evidence, {
    scores: [
      point('open', 4, 'I led 5 people.', 'team of 5'),
      point('lost', 4, 'I led 5 people.', 'team of 5'),
      point('said', 4, 'I led 50 people.', 'team of 5'),
    ] as Parameters<typeof checkScores>[2]['scores'],
    followUps: [{ itemId: 'nobody', question: 'Synthetic?' }],
    prepare: [],
  })
  assert.deepEqual(
    checked.scores.map(({ itemId, score, example }) => [itemId, score, !!example]),
    [
      ['open', 1, true],
      ['said', 4, false],
    ],
  )
  const next = nextRound(items, checked)
  assert.deepEqual([next.rework, next.uncovered, next.followUps], [['silent'], ['open'], []])
})

void test(
  'a new revision is read afresh, and a late answer about the old one is dropped',
  slow,
  async (t) => {
    const { add, read, settled, queue, run, db, tasks } = await reading(t, { claude: true })
    const { id } = await add()
    const next = { ...parseTranscriptText('Screen', clean), revision: '2' }
    assert.equal((await importTranscript(db, next)).id, id)
    await answerAsWorker(queue, answer)
    await until('the first reading to end', async () => (await tasks())[0].answer === null, poll)
    assert.deepEqual((await read(id)).items, [])
    await run('startInterviewReading', { interviewId: id })
    await answerAsWorker(queue, answer)
    await settled(id)
    correct(await read(id))
  },
)

void test('an app killed while saving finishes once, and a failed scoring keeps the last scores', async (t) => {
  const host = await localApp(t, { synthetic: true })
  const claude = join(host.root, 'Claude.app')
  mkdirSync(claude)
  const before = process.env.JOB_APPLIER_CLAUDE_APP
  process.env.JOB_APPLIER_CLAUDE_APP = claude
  t.after(() => {
    if (before === undefined) delete process.env.JOB_APPLIER_CLAUDE_APP
    else process.env.JOB_APPLIER_CLAUDE_APP = before
  })
  await host.start()
  claudeHasPlugin()
  chooseAssistant('claude')
  const { id } = await host.post('/interviews/import-text', pasted)
  const died = host.dieAt('saveInterviewReading', 'after')
  await answerAsWorker(taskQueue(host.db), answer)
  await died
  await host.kill()
  await host.start()
  await until('the run to end', async () => {
    const runs = await host.db
      .selectFrom('workflowRuns')
      .select('status')
      .where('workflow', '=', 'readInterviewTranscript')
      .execute()
    assert.equal(runs.length, 1)
    return runs[0].status !== 'running'
  })
  const page = () => host.post('/interviews/read', { interviewId: id })
  correct(await page())
  const diedAgain = host.dieAt('saveInterviewScores', 'after')
  await answerAsWorker(taskQueue(host.db), scores)
  await diedAgain
  await host.kill()
  await host.start()
  await until('the scoring to end', async () => (await page()).review.state === 'done')
  await until('the text to go', async () => {
    const open = await host.db.selectFrom('jobApplierAssistantTasks').select('answer').execute()
    return open.every((task) => task.answer === null)
  })
  const tasks = await host.db.selectFrom('jobApplierAssistantTasks').selectAll().execute()
  assert.deepEqual(
    tasks.map((task) => [task.claims, task.prompt, task.answer]),
    [
      [1, null, null],
      [1, null, null],
    ],
  )

  // The page's button asks again. When that fails, it says so and the earlier scores stay.
  await host.post('/interviews/score', { interviewId: id })
  await failTask(taskQueue(host.db))
  await until('the second scoring to end', async () => (await page()).review.state !== 'scoring')
  const { review } = await page()
  assert.deepEqual([review.state, review.scores.length], ['failed', 2])
})

void test('deleting an interview takes its transcript back from a waiting task', async (t) => {
  const host = await reading(t, { claude: true })
  const { id } = await host.add()
  await until('the task', async () => (await host.queue.waiting()).length > 0)
  await host.run('deleteInterview', { interviewId: id })
  const [task] = await host.tasks()
  assert.deepEqual([task.state, task.prompt], ['cancelled', null])
})

const transcript = (patch = {}) => ({ ...parseTranscriptText('Screen.txt', clean), ...patch })

async function setup(t: { after: (fn: () => unknown) => void }) {
  const db = await freshDatabase()
  const root = mkdtempSync(join(tmpdir(), 'interviews-'))
  const content = new LocalContent(
    { localFileUploadPath: root, uploadUrlPrefix: '/upload', assetUrlPrefix: '/content' },
    new ConsoleLogger(),
    'test-signing-key',
  )
  t.after(async () => {
    await db.destroy()
    rmSync(root, { recursive: true, force: true })
  })
  const upload = async (text: string | Uint8Array, name = 'Screen.txt') => {
    const { fileKey } = await transcriptUpload(content, name, 'text/plain')
    await content.writeFile({
      bucket: 'files',
      key: fileKey,
      stream: Readable.from([Buffer.from(text)]),
    })
    return { fileKey, name }
  }
  const files = () => content.listFilesByPrefix('files', 'interviews/')
  return { db, content, upload, files }
}
type Setup = Awaited<ReturnType<typeof setup>>

const application = (db: Setup['db'], status: string, statusSetAt?: number) =>
  addApplication(db, '42', { status, statusSetAt, notes: 'kept' })
const state = async (db: Setup['db']) => {
  const row = await db.selectFrom('jobApplierApplications').selectAll().executeTakeFirstOrThrow()
  return { ...JSON.parse(row.dataJson), version: row.version }
}

void test('the same transcript imports once and a new revision joins the same interview', async (t) => {
  const { db } = await setup(t)
  const first = await importTranscript(db, transcript({ source: 'fathom', externalId: 'm1' }))
  assert.equal(first.duplicate, false)
  assert.deepEqual(await importTranscript(db, transcript({ source: 'fathom', externalId: 'm1' })), {
    id: first.id,
    duplicate: true,
  })
  assert.deepEqual(
    await importTranscript(
      db,
      transcript({ source: 'fathom', externalId: 'm1', revision: '2', title: 'Fixed' }),
    ),
    { id: first.id, duplicate: false },
  )
  const interviews = await db.selectFrom('jobApplierInterviews').selectAll().execute()
  assert.deepEqual(
    interviews.map((i) => [i.id, i.title, i.jobId, i.extractionState]),
    [[first.id, 'Fixed', null, 'none']],
  )
  assert.equal((await db.selectFrom('jobApplierTranscripts').selectAll().execute()).length, 2)
})

void test('an uploaded file is kept, with its key on the row', async (t) => {
  const { db, content, upload, files } = await setup(t)
  const file = await upload(clean, 'Acme screen.txt')
  const { fileKey } = file
  const first = await importTranscriptFile(db, content, file)
  assert.equal(first.duplicate, false)
  const row = await db.selectFrom('jobApplierTranscripts').selectAll().executeTakeFirstOrThrow()
  assert.equal(row.fileKey, fileKey)
  assert.equal(JSON.parse(row.dataJson).title, 'Acme screen')
  // A repeat of the same call keeps the file; a second upload of the same words does not.
  assert.deepEqual(await importTranscriptFile(db, content, file), {
    id: first.id,
    duplicate: true,
  })
  assert.equal((await importTranscriptFile(db, content, await upload(clean))).duplicate, true)
  assert.deepEqual(await files(), [fileKey])
})

void test('a file uploaded after the same words were pasted is attached to them', async (t) => {
  const { db, content, upload, files } = await setup(t)
  await importTranscript(db, transcript())
  const file = await upload(clean)
  const { fileKey } = file
  assert.equal((await importTranscriptFile(db, content, file)).duplicate, true)
  const row = await db.selectFrom('jobApplierTranscripts').selectAll().executeTakeFirstOrThrow()
  assert.equal(row.fileKey, fileKey)
  assert.deepEqual(await files(), [fileKey])
})

void test('empty, binary and foreign files are refused and leave nothing behind', async (t) => {
  const { db, content, upload, files } = await setup(t)
  for (const bytes of ['', new Uint8Array([0xff, 0xfe, 0, 1]), 'PK\u0003\u0004\0\0'])
    await assert.rejects(importTranscriptFile(db, content, await upload(bytes)))
  for (const fileKey of ['resumes/secret.pdf', 'interviews/../x.txt', await missingKey(content)])
    await assert.rejects(importTranscriptFile(db, content, { fileKey, name: 'a.txt' }), /upload/i)
  await assert.rejects(transcriptUpload(content, 'call.docx', 'text/plain'), /txt/i)
  assert.deepEqual(await files(), [])
  assert.equal((await db.selectFrom('jobApplierInterviews').selectAll().execute()).length, 0)
})
const missingKey = async (content: Setup['content']) =>
  (await transcriptUpload(content, 'never-sent.txt', 'text/plain')).fileKey

void test('mapping a finished interview marks the application Interview Complete', async (t) => {
  const { db } = await setup(t)
  await application(db, 'Interview Scheduled', 1000)
  const before = await state(db)
  const { id } = await importTranscript(db, transcript({ endedAt: '2026-12-01T10:00:00Z' }))
  await mapInterview(db, { interviewId: id, jobId: '42', round: ' Recruiter call ' })
  const after = await state(db)
  assert.equal(after.status, 'Interview Complete')
  // Mail is replayed over the baseline, so a later email must start from here.
  assert.deepEqual(after.baseline, { status: 'Interview Complete', at: after.statusSetAt })
  assert.equal(after.statusSetAt, Date.parse('2026-12-01T10:00:00Z'))
  assert.equal(after.notes, 'kept')
  assert.equal(after.version, 2)
  const row = await db.selectFrom('jobApplierInterviews').selectAll().executeTakeFirstOrThrow()
  assert.deepEqual([row.jobId, row.round, row.mappedBy], ['42', 'Recruiter call', 'user'])
  await mapInterview(db, { interviewId: id, jobId: '42', round: 'Recruiter call' })
  assert.equal((await state(db)).version, 2)
  await mapInterview(db, { interviewId: id, jobId: null, round: '' })
  const unmapped = await db.selectFrom('jobApplierInterviews').selectAll().executeTakeFirstOrThrow()
  assert.deepEqual([unmapped.jobId, unmapped.mappedBy], [null, null])
  // Taking it off again puts the earlier status back, and all that belongs to it.
  assert.deepEqual(await state(db), { ...before, version: 3 })
  // A status that was set again since stays, even the same one.
  await mapInterview(db, { interviewId: id, jobId: '42', round: '' })
  const again = { ...(await state(db)), statusSetAt: 5, baseline: { status: after.status, at: 5 } }
  const { version: _, ...data } = again
  await db
    .updateTable('jobApplierApplications')
    .set({ dataJson: JSON.stringify(data) })
    .execute()
  await mapInterview(db, { interviewId: id, jobId: null, round: '' })
  assert.deepEqual(await state(db), again)
})

void test('the status only moves when the existing rule allows it', async (t) => {
  const cases: [string, number | undefined, string | null, string][] = [
    ['Applied', undefined, null, 'Interview Complete'],
    ['Interview Requested', 1000, null, 'Interview Complete'],
    ['Rejected', 1000, null, 'Rejected'],
    ['Offer', 1000, null, 'Offer'],
    ['Interview Scheduled', undefined, null, 'Interview Scheduled'],
    [
      'Interview Scheduled',
      Date.parse('2026-12-10'),
      '2026-12-01T10:00:00Z',
      'Interview Scheduled',
    ],
    ['Interview Scheduled', 1000, null, 'Interview Scheduled'],
    ['Applied', undefined, '2999-01-01T00:00:00Z', 'Applied'],
  ]
  for (const [status, statusSetAt, endedAt, expected] of cases) {
    const { db } = await setup(t)
    await application(db, status, statusSetAt)
    const { id } = await importTranscript(db, transcript({ endedAt }))
    await mapInterview(db, { interviewId: id, jobId: '42', round: '' })
    assert.equal((await state(db)).status, expected, `${status} ${statusSetAt} ${endedAt}`)
  }
})

void test('the storage key holds nothing from the file name', async (t) => {
  const { content } = await setup(t)
  const { fileKey } = await transcriptUpload(content, 'Alex Example offer.VTT', 'text/vtt')
  assert.match(fileKey, /^interviews\/[0-9a-f-]{36}\.vtt$/)
})

void test('mapping to a missing role or interview changes nothing', async (t) => {
  const { db } = await setup(t)
  const { id } = await importTranscript(db, transcript())
  await assert.rejects(mapInterview(db, { interviewId: id, jobId: '42', round: '' }), /not found/i)
  await assert.rejects(
    mapInterview(db, { interviewId: 'nope', jobId: null, round: '' }),
    /not found/i,
  )
})

void test('deleting removes the rows and files, and can be repeated after stopping halfway', async (t) => {
  const { db, content, upload, files } = await setup(t)
  const { id } = await importTranscriptFile(db, content, await upload(clean))
  const other = await importTranscriptFile(db, content, await upload('Alex: another call'))
  for (const interviewId of [id, other.id])
    await db
      .insertInto('jobApplierInterviewItems')
      .values({ interviewId, id: 'q1', position: 0, type: 'question', dataJson: '{}' })
      .execute()
  const failing = Object.create(content) as typeof content
  failing.deleteFile = async () => false
  await assert.rejects(removeInterview(db, failing, id), /could not delete/i)
  assert.equal((await db.selectFrom('jobApplierTranscripts').selectAll().execute()).length, 2)
  // Stopped after the file went but before the rows did.
  const row = await db
    .selectFrom('jobApplierTranscripts')
    .select('fileKey')
    .where('interviewId', '=', id)
    .executeTakeFirstOrThrow()
  await content.deleteFile({ bucket: 'files', key: row.fileKey! })
  await removeInterview(db, content, id)
  await removeInterview(db, content, id)
  for (const table of ['jobApplierTranscripts', 'jobApplierInterviewItems'] as const)
    assert.deepEqual(
      (await db.selectFrom(table).select('interviewId').execute()).map((r) => r.interviewId),
      [other.id],
    )
  assert.equal((await db.selectFrom('jobApplierInterviews').selectAll().execute()).length, 1)
  assert.equal((await files()).length, 1)
})

const stored = (id: string, type: InterviewItem['type']): InterviewItem => ({
  id,
  type,
  text: 'Synthetic ' + type,
  quotes: [{ segmentId: 0, text: 'words' }],
  parts: [{ text: 'All of it', state: 'unanswered' }],
  answer: null,
  speakerInferred: false,
})

void test('the page adds, reads, attaches and deletes an interview', async (t) => {
  const app = await localApp(t, { synthetic: true })
  await app.start()
  assert.deepEqual(await app.post('/interviews/list', {}), { interviews: [] })

  const pasted = { title: 'Screen', text: clean }
  const { id } = await app.post('/interviews/import-text', pasted)
  assert.deepEqual(await app.post('/interviews/import-text', pasted), { id, duplicate: true })
  const row = { id, jobId: null, round: '', title: 'Screen', startedAt: null }
  assert.deepEqual(await app.post('/interviews/list', {}), { interviews: [row] })

  // Stored out of order, shown in the order they came up.
  for (const [position, type] of [
    [1, 'requirement'],
    [0, 'question'],
  ] as const)
    await app.db
      .insertInto('jobApplierInterviewItems')
      .values({
        interviewId: id,
        id: 'item-' + position,
        position,
        type,
        dataJson: JSON.stringify(stored('item-' + position, type)),
      })
      .execute()
  const read = await app.post('/interviews/read', { interviewId: id })
  assert.deepEqual(
    read.items.map((each: InterviewItem) => each.type),
    ['question', 'requirement'],
  )
  assert.equal(read.segments[0].id, 0)

  await app.post('/interviews/attach', { interviewId: id, jobId: null, round: 'Screen' })
  const listed = await app.post('/interviews/list', {})
  assert.equal(listed.interviews[0].round, 'Screen')

  await app.post('/interviews/delete', { interviewId: id })
  assert.deepEqual(await app.post('/interviews/list', {}), { interviews: [] })
  assert.equal((await app.request('POST', '/interviews/read', { interviewId: id })).status, 404)
})

const mailbox = 'test@example.org'
const quiet = () => {}
const logger = { info: quiet, warn: quiet, error: quiet, debug: quiet, trace: quiet }
const reply = (answer: object): FakeReply => ({ answer: JSON.stringify(answer) })
const proposal = reply(replyAnswers.proposal(mailbox))
const sent = reply(replyAnswers.sent)
const inSentMail = (found: boolean) => reply(replyAnswers.inSentMail(mailbox, found))
const limit: FakeReply = {
  error: { code: 'quota', message: 'Synthetic.', effects: 'none', resumeAt: Date.now() + 1000 },
}

/** The compiled workflow and its real steps, with a scripted assistant and the pauses skipped. */
async function prepared(t: TestContext, script: FakeReply[]) {
  const provider = fakeProvider(script)
  setProviderForTests(provider)
  t.after(() => setProviderForTests(null))
  const db = await appDatabase(t)
  const workflows = new InMemoryWorkflowService()
  const services = { kysely: db, logger, workflowService: workflows } as never
  await pikkuServices(async () => ({}))({} as never, services)
  const all = { ...steps, pickTextProvider, watchTextTask, checkUsageLimit, clearTextTask }
  const rpc = {
    rpcWithWire: (name: keyof typeof all, data: never, wire: never) =>
      (all[name].func as (...args: never[]) => unknown)(services, data, wire),
  }
  t.mock.method(globalThis, 'setTimeout', (run: () => void) => setImmediate(run))

  await addApplication(db, '1', { status: 'Applied', applied: '2019-12-01' })
  await saveMail(db, mailbox, [
    MailItem.parse({
      messageId: 'm-1',
      threadId: 't-1',
      direction: 'received',
      sentAt: Date.now() - 3600_000,
      sender: 'Recruiter <recruiter@example.org>',
      subject: 'Synthetic subject',
      kind: 'interview_requested',
      summary: 'Synthetic summary',
      jobId: '1',
      candidates: [],
      state: 'filed',
      movesForward: 'yes',
    }),
  ])
  const [{ id }] = await openReplies(db, mailbox)
  let failure: unknown
  const start = (runId: string) =>
    workflows
      .startWorkflow(
        'interviewReply',
        { replyId: id, jobId: '1' },
        { type: 'internal' },
        rpc as never,
        {
          inline: true,
          runId,
        },
      )
      .catch((error: unknown) => void (failure = error))
  /** Looks until `done` says so, for at most two seconds. */
  const reach = async <T>(what: string, done: () => Promise<T | false | undefined>) => {
    for (let tries = 0; tries < 1000; tries++) {
      const found = await done()
      if (found) return found
      await sleep(2)
    }
    const history = await workflows.getRunHistory('run')
    const steps = history.map((s) => [s.stepName, s.status, s.error])
    return assert.fail(what + ': ' + String(failure) + JSON.stringify(steps))
  }
  const settled = (runId: string) =>
    reach('the run to end', async () => {
      const run = (await workflows.getRun(runId))!
      return !['running', 'suspended'].includes(run.status) && run
    })
  const atGate = (runId: string) =>
    reach('the gate', async () =>
      (await workflows.getRunHistory(runId)).some((step) =>
        step.stepName.endsWith(interviewReplyApproval),
      ),
    )
  await start('run')
  await atGate('run')
  const call = (name: keyof typeof steps, data: unknown) =>
    (steps[name].func as (...args: unknown[]) => Promise<unknown>)(services, data, {})
  const decide = (approve: boolean, revision: number) =>
    call('decideInterviewReply', { id, approve, revision })
  const row = () =>
    db.selectFrom('jobApplierInterviewReplies').selectAll().executeTakeFirstOrThrow()
  const waiting = async () => (await repliesForPerson(db, workflows)).map((each) => each.state)
  const asked = () => provider.calls.map((each) => each.capability)
  return { db, workflows, provider, id, start, settled, call, decide, row, waiting, asked }
}

void test('nothing is sent without a yes for the saved draft, and an approved reply goes out once', async (t) => {
  const app = await prepared(t, [proposal, limit, sent, inSentMail(true)])
  assert.equal(interviewReplyGate, interviewReplyApproval)
  // The run waits at the gate with the proposal saved, and only the calendar was read.
  assert.deepEqual(app.asked(), ['connector.calendar.read'])
  assert.deepEqual(await app.waiting(), ['review'])
  assert.deepEqual(
    [(await app.row()).draft, (await app.row()).revision],
    ['PRIVATE first draft', 1],
  )

  // An edit is a new revision. A yes for the draft as it was is refused, and so is a stale edit.
  const edit = { id: app.id, revision: 1, draft: 'PRIVATE edited draft' }
  assert.deepEqual(await app.call('saveInterviewReplyDraft', edit), { revision: 2 })
  await assert.rejects(app.call('saveInterviewReplyDraft', edit), { name: 'ConflictError' })
  await assert.rejects(app.decide(true, 1), { name: 'ConflictError' })
  assert.deepEqual(app.asked(), ['connector.calendar.read'])
  assert.equal((await app.workflows.getRun('run'))!.status, 'suspended')

  await app.decide(true, 2)
  assert.deepEqual((await app.settled('run')).output, { outcome: 'sent' })
  // A usage limit before any worker had the send is waited out, and the same task is asked again.
  assert.deepEqual(app.asked(), [
    'connector.calendar.read',
    'connector.gmail.send',
    'connector.gmail.send',
    'connector.gmail.read',
  ])
  const [, first, second] = app.provider.calls
  assert.equal(first.taskId, second.taskId)
  assert.match(second.prompt, /PRIVATE edited draft/)
  assert.doesNotMatch(second.prompt, /first draft/)
  assert.deepEqual([(await app.row()).outcome, (await app.row()).settledBy], ['sent', 'check'])
  assert.deepEqual(await app.waiting(), [])
  // The run keeps IDs and numbers. No address, draft or answer is in its history.
  const history = JSON.stringify(await app.workflows.getRunHistory('run'))
  assert.match(history, /sendInterviewReply/)
  assert.doesNotMatch(history, /PRIVATE|example\.org|Synthetic/)
  // Nothing more can be decided or edited, and the thread gets no second reply.
  await assert.rejects(app.decide(true, 2), { name: 'ConflictError' })
  assert.deepEqual(await openReplies(app.db, mailbox), [])
})

void test('a decline ends the run with nothing sent', async (t) => {
  const app = await prepared(t, [proposal, sent])
  await app.decide(false, 1)
  assert.deepEqual((await app.settled('run')).output, { outcome: 'declined' })
  assert.deepEqual(app.asked(), ['connector.calendar.read'])
  assert.equal((await app.row()).sendAskedMs, null)
  assert.deepEqual(await app.waiting(), [])
})

void test('a send that the sent mail does not show stays unknown and is never sent again', async (t) => {
  const app = await prepared(t, [proposal, sent, inSentMail(false), sent])
  await app.decide(true, 1)
  assert.deepEqual((await app.settled('run')).output, { outcome: 'uncertain' })
  assert.deepEqual(await app.waiting(), ['uncertain'])
  assert.equal(app.asked().filter((kind) => kind === 'connector.gmail.send').length, 1)

  // A second run for the same reply stops at its first step and asks for nothing.
  await app.start('second')
  assert.equal((await app.settled('second')).status, 'failed')
  assert.equal(app.provider.calls.length, 3)
  assert.equal((await app.row()).outcome, 'uncertain')

  // Only the person settles it, once.
  await app.call('settleInterviewReplySend', { id: app.id, sent: false })
  assert.deepEqual([(await app.row()).outcome, (await app.row()).settledBy], ['notSent', 'person'])
  assert.deepEqual(await app.waiting(), [])
  await assert.rejects(app.call('settleInterviewReplySend', { id: app.id, sent: true }), {
    name: 'ConflictError',
  })
  assert.equal(app.provider.calls.length, 3)
})
