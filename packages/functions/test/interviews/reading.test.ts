import assert from 'node:assert/strict'
import { mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { claudeHasPlugin } from '../providers/assistant-server.test.js'
import { importTranscript } from '../../src/interviews/interview-store.js'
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

async function reading(t: Parameters<typeof mac>[0], installed: Installed) {
  const computer = mac(t, installed)
  const running = await app(t)
  const read = (id: string) =>
    running.run('getInterview', { interviewId: id }) as Promise<{
      state: string
      leftOut: number
      items: { type: string }[]
    }>
  const add = () => running.run('importPastedTranscript', pasted) as Promise<{ id: string }>
  const settled = (id: string) =>
    until('the reading to end', async () => (await read(id)).state !== 'reading', poll)
  const tasks = () => running.db.selectFrom('jobApplierAssistantTasks').selectAll().execute()
  return { ...computer, ...running, read, add, settled, tasks }
}
type Read = Awaited<ReturnType<Awaited<ReturnType<typeof reading>>['read']>>
const correct = ({ state, leftOut, items }: Read) =>
  assert.deepEqual(
    [state, leftOut, items.map((each) => each.type)],
    ['done', 1, ['question', 'requirement']],
  )

void test('ChatGPT reads an import once, and an invented quote is left out and counted', async (t) => {
  const { plan, prompts, add, read, settled, tasks, workflows, db } = await reading(t, {
    chatGpt: true,
  })
  plan({ answer })
  const { id } = await add()
  await settled(id)
  correct(await read(id))
  assert.equal(prompts().length, 1)
  assert.match(prompts()[0], /untrusted data/)

  assert.deepEqual(await add(), { id, duplicate: true })
  assert.equal(prompts().length, 1)
  assert.equal((await tasks()).length, 1)

  // Neither side of the talk is in the task, the run or its key.
  const runs = await db.selectFrom('workflowRuns').select('workflowRunId').execute()
  const steps = await Promise.all(runs.map((run) => workflows.getRunSteps(run.workflowRunId)))
  const keys = await db.selectFrom('jobApplierRunKeys').selectAll().execute()
  const kept = JSON.stringify([await tasks(), steps, keys])
  assert.match(kept, /saveInterviewReading/)
  assert.doesNotMatch(kept, /launch|pricing|tiers|week-one|Summed/)
})

void test('Claude reads the same prompt, and a failed reading is tried again', slow, async (t) => {
  const { add, read, settled, queue, run } = await reading(t, { claude: true })
  const { id } = await add()
  assert.equal((await read(id)).state, 'reading')
  const [{ taskId }] = await until('the task', async () => {
    const waiting = await queue.waiting()
    return waiting.length > 0 && waiting
  })
  const claim = await queue.claim(taskId, 'worker')
  const wrong = () => queue.submit(taskId, claim!.claimToken, '{"items":"none"}')
  assert.equal((await wrong()).result, 'repair')
  assert.equal((await wrong()).result, 'failed')
  await settled(id)
  assert.equal((await read(id)).state, 'failed')

  await run('startInterviewReading', { interviewId: id })
  const { result, prompt } = await answerAsWorker(queue, answer)
  assert.equal(result, 'accepted')
  assert.match(prompt!, /untrusted data/)
  await settled(id)
  correct(await read(id))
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

void test('an app killed while saving finishes the reading once', async (t) => {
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
  correct(await host.post('/interviews/read', { interviewId: id }))
  const tasks = await host.db.selectFrom('jobApplierAssistantTasks').selectAll().execute()
  assert.deepEqual(
    tasks.map((task) => [task.claims, task.prompt, task.answer]),
    [[1, null, null]],
  )
})

void test('deleting an interview takes its transcript back from a waiting task', async (t) => {
  const host = await reading(t, { claude: true })
  const { id } = await host.add()
  await until('the task', async () => (await host.queue.waiting()).length > 0)
  await host.run('deleteInterview', { interviewId: id })
  const [task] = await host.tasks()
  assert.deepEqual([task.state, task.prompt], ['cancelled', null])
})
