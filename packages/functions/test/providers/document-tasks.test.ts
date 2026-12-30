import assert from 'node:assert/strict'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { DocumentContext, Proposal } from '../../src/job-applier/outline.schemas.js'
import { acceptReview } from '../../src/job-applier/document-model.js'
import { runPath } from '../../src/job-applier/outline.js'
import { writeJson, writePrivate } from '../../src/job-applier/storage.js'
import { runRules } from '../../src/learning/rules.js'
import { chooseAssistant } from '../../src/providers/settings.js'
import { Extraction } from '../../src/job-applier/requirement.schemas.js'
import { acceptExtraction, postingSnapshot } from '../../src/job-applier/requirements.js'
import { localSheetStore } from '../../src/job-applier/local-sheet-store.js'
import { syntheticFiles } from '../lib/fixtures/synthetic.js'
import { limitWait, usageLimitBackoffMs } from '../../src/providers/usage-limit.js'
import { documentAnswers, reviewedText } from '../lib/fixtures/areas/documents.js'
import { answerAsWorker, app, mac, type Installed } from './setup-machine.test.js'

const { draft, rejected, review } = documentAnswers
const input = DocumentContext.parse({
  id: '42',
  region: 'EU',
  document: 'resume',
  version: 'v',
  contextHash: 'context',
  company: 'Example',
  title: 'Product lead',
  name: 'Alex',
  resume: '12 years in product.\nSigned five customers.',
  description: 'Manage B2B software.',
  profileFacts: [],
  companyInfo: '',
  sections: [],
  years: '12',
  source: 'source',
  sourceHash: 'archive',
  notes: '',
  requirements: [
    {
      id: 'one',
      text: 'Sell B2B',
      quote: 'Sell B2B',
      importance: 'required',
      kind: 'qualification',
      rank: 1,
    },
  ],
  editable: [{ field: 'summary', text: '12 years in product.' }],
  lines: ['summary', 'sales'],
})

async function writing(t: TestContext, installed: Installed) {
  const computer = mac(t, installed)
  const running = await app(t)
  // Its requirements were read before, so a run starts to write at once.
  syntheticFiles(computer.root)
  await acceptExtraction(localSheetStore(running.db), {
    ...{ jobId: '42', sourceHash: postingSnapshot('42').sourceHash },
    extraction: Extraction.parse({
      requirements: [
        {
          ...{ text: 'Sell B2B', quote: 'Synthetic' },
          importance: 'required',
          priority: 'P1',
          kind: 'qualification',
        },
      ],
    }),
  })
  const generate = async () => {
    const { runId } = await running.start('generateReviewedDocument', input)
    writeJson(runPath({ id: '42', region: 'EU', document: 'resume' }), runId)
    return runId
  }
  const finished = async (runId: string) => {
    const run = await running.over(runId)
    const tasks = await running.db.selectFrom('jobApplierAssistantTasks').selectAll().execute()
    return { status: run.status, output: run.output, tasks }
  }
  const progress = (runId: string) =>
    running.run('getDocumentGeneration', { id: '42', region: 'EU', document: 'resume', runId })
  return { ...computer, ...running, generate, finished, progress }
}

void test('ChatGPT writes, then reviews in a thread of its own', async (t) => {
  const { plan, prompts, generate, finished } = await writing(t, { chatGpt: true })
  plan({ answer: [draft, review] })
  const { status, output, tasks } = await finished(await generate())
  assert.equal(status, 'completed')
  assert.equal(Proposal.parse(output).changes[0].text, reviewedText)
  assert.equal(prompts().length, 2)
  // One that was written from an estimate says so.
  const written = { ...input, estimated: true, text: reviewedText, changes: [] }
  assert.match(acceptReview(written, structuredClone(review)).validation.concerns[0], /estimate/)
  assert.match(prompts()[1], /sole independent adversarial reviewer/)
  assert.match(prompts()[1], /room for improvement/)
  assert.deepEqual(new Set(tasks.map((task) => task.provider)), new Set(['codex']))
  // Neither the résumé nor an answer stays behind.
  assert.ok(tasks.every((task) => task.prompt === null && task.answer === null))
})

void test('a saved résumé rule reaches both turns, and what it changed is recorded', async (t) => {
  const { db, root, plan, prompts, generate, finished } = await writing(t, { chatGpt: true })
  // Recording looks the changed field up in the main résumé's template.
  for (const name of ['', 'us-main', 'eu-enterprise']) {
    const folder = join(root, 'local/cv-editor', name)
    writeJson(join(folder, 'draft.json'), { summary: '12 years in product.' })
    writePrivate(
      join(folder, 'template.html'),
      '<main class="page"><p><span data-field="summary"></span></p></main>',
    )
  }
  await db
    .insertInto('jobApplierLearningRules')
    .values({
      ruleId: 'outcome',
      resume: null,
      pattern: 1,
      text: 'Open with the outcome.',
      kind: 'style',
      section: 'any',
      status: 'on',
      origin: 'typed',
      createdMs: 1,
    })
    .execute()
  const ruled = { ...review, changes: [{ ...review.changes[0], rules: ['R1'] }] }
  plan({ answer: [draft, ruled] })
  const runId = await generate()
  assert.equal((await finished(runId)).status, 'completed')
  assert.equal(prompts().length, 2)
  for (const prompt of prompts()) assert.match(prompt, /^R1 .*Open with the outcome\.$/m)
  assert.deepEqual((await runRules(db, runId)).fields, { summary: ['Open with the outcome.'] })
})

void test('a new choice during a run changes only the next run', async (t) => {
  const both = await writing(t, { chatGpt: true, claude: true })
  chooseAssistant('codex')
  both.plan({ answer: [draft, review] })
  const runId = await both.generate()
  while (!both.prompts().length) await new Promise((r) => setTimeout(r, 5))
  chooseAssistant('claude')
  const { status, tasks } = await both.finished(runId)
  assert.equal(status, 'completed')
  assert.equal(both.prompts().length, 2)
  assert.ok(tasks.every((task) => task.provider === 'codex'))
})

void test('a wrong answer is repaired once, then named', async (t) => {
  const { plan, prompts, generate, finished } = await writing(t, { chatGpt: true })
  plan({ answer: [rejected, draft, review] })
  assert.equal((await finished(await generate())).status, 'completed')
  assert.equal(prompts().length, 3)
  assert.match(prompts()[1], /previous answer was rejected/)
})

void test('signed_out ends the run once, with its reason', async (t) => {
  const { plan, prompts, generate, finished, progress, started } = await writing(t, {
    chatGpt: true,
    claude: true,
  })
  chooseAssistant('codex')
  plan({ error: { message: 'x', codexErrorInfo: 'unauthorized' } })
  const runId = await generate()
  assert.equal((await finished(runId)).status, 'failed')
  assert.equal(prompts().length, 1)
  const view = (await progress(runId)) as Record<string, unknown>
  assert.deepEqual([view.problem, view.assistant], ['signed_out', 'ChatGPT'])
  assert.ok(started().every((line) => line.includes('codex')))
})

void test('a usage limit is waited out until its reset, then the run finishes by itself', async (t) => {
  const { plan, prompts, generate, finished, workflows } = await writing(t, { chatGpt: true })
  const later = Math.floor(Date.now() / 1000) + 3600
  plan({ error: { message: 'x', codexErrorInfo: 'usageLimitExceeded' }, resetsAt: later })
  const runId = await generate()
  // The first turn has read its plan by now. The limit is over for the turns after it.
  while (!prompts().length) await new Promise((r) => setTimeout(r, 5))
  plan({ answer: [draft, draft, review] })
  const { status, tasks } = await finished(runId)
  assert.equal(status, 'completed')
  assert.equal(prompts().length, 3)
  assert.deepEqual(
    tasks.map((task) => [task.state, task.errorCode, task.resumeMs]),
    [
      ['failed', 'quota', later * 1000],
      ['answered', null, null],
      ['answered', null, null],
    ],
  )
  const steps = (await workflows.getRunHistory(runId)).map((step) => step.stepName)
  assert.deepEqual(
    steps.filter((name) => name.startsWith('Wait out')),
    ['Wait out the usage limit on the draft 1'],
  )

  // The wait is the reset time and a minute, or the back-off when the assistant gives no time.
  const stopped = (error: object) =>
    limitWait({ state: 'failed', error: { code: 'quota', message: '', ...error } as never }, 4000)
  assert.equal(stopped({ effects: 'none', resumeAt: 10_000 }).wait, '66s')
  assert.equal(stopped({ effects: 'none' }).wait, usageLimitBackoffMs / 1000 + 's')
  assert.deepEqual(stopped({ effects: 'none' }).rounds, [1, 2, 3, 4, 5])
  // Work that may have changed something outside is never asked again.
  assert.deepEqual(stopped({ effects: 'possible' }), { limited: false, wait: '0s', rounds: [] })
})

void test('nothing starts while the choice is open or its app is gone', async (t) => {
  const { generate, finished, started, install, run } = await writing(t, {
    chatGpt: true,
    claude: true,
  })
  const start = () => run('startDocumentGeneration', { id: '42', region: 'EU', document: 'resume' })
  await assert.rejects(start(), /Choose an assistant/)
  assert.equal((await finished(await generate())).status, 'failed')
  chooseAssistant('claude')
  install({ claude: false })
  await assert.rejects(start(), /Claude app is not installed/)
  assert.equal((await finished(await generate())).status, 'failed')
  assert.deepEqual(started(), [])
})

void test('choosing Claude moves writing and reviewing there', { timeout: 90_000 }, async (t) => {
  const { generate, finished, started, queue, progress } = await writing(t, {
    chatGpt: true,
    claude: true,
  })
  chooseAssistant('claude')
  const runId = await generate()
  const first = await answerAsWorker(queue, draft)
  assert.equal(((await progress(runId)) as { assistant: string }).assistant, 'Claude')
  const second = await answerAsWorker(queue, review)
  assert.deepEqual([first.result, second.result], ['accepted', 'accepted'])
  assert.match(second.prompt, /sole independent adversarial reviewer/)
  const { status, output, tasks } = await finished(runId)
  assert.equal(status, 'completed')
  assert.equal(Proposal.parse(output).changes[0].text, reviewedText)
  assert.ok(tasks.every((task) => task.provider === 'claude' && task.prompt === null))
  assert.deepEqual(started(), [])
})
