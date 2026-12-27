import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { claudeHasPlugin } from '../providers/assistant-server.test.js'
import { importTranscript } from '../../src/interviews/interview-store.js'
import type { InterviewItem } from '../../src/interviews/interview.schemas.js'
import { checkScores, nextRound } from '../../src/interviews/scoring.js'
import { parseTranscriptText } from '../../src/interviews/transcript-text.js'
import { chooseAssistant } from '../../src/providers/settings.js'
import { taskQueue } from '../../src/providers/task-queue.js'
import { localApp, until } from '../lib/fixtures/local-app.js'
import { answerAsWorker, app, mac, type Installed } from '../providers/setup-machine.test.js'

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
const point = (itemId: string, score: number, text: string, quote: string) => ({
  itemId,
  score,
  reason: 'Synthetic reason',
  missing: 'Synthetic gap',
  example: { text, quotes: [quote] },
  prepare: 'Synthetic homework',
})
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
