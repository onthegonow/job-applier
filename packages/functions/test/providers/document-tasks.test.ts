import assert from 'node:assert/strict'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import type { z } from 'zod'
import { DocumentContext, Proposal } from '../../src/job-applier/outline.schemas.js'
import {
  assessment,
  completeAssessment,
  requestAssessment,
} from '../../src/job-applier/assessment.js'
import { lookForAssessment } from '../../src/job-applier/document-evidence.js'
import { acceptReview } from '../../src/job-applier/document-model.js'
import { resume } from '../../src/job-applier/drafts.js'
import { runPath } from '../../src/job-applier/outline.js'
import {
  applicationFolder,
  jobApplierPaths,
  readJson,
  writeJson,
  writePrivate,
} from '../../src/job-applier/storage.js'
import { currentDocument, recordExport } from '../../src/learning/approvals.js'
import { RequirementLines } from '../../src/learning/learning.schemas.js'
import { recordEdit } from '../../src/learning/learning-store.js'
import { runRules } from '../../src/learning/rules.js'
import { importJobs } from '../../src/job-applier/tracker.js'
import { saveJobSearch } from '../../src/job-applier/onboarding.js'
import { trackedJob } from '../../src/job-applier/tracked-jobs.js'
import { setProviderForTests } from '../../src/providers/registry.js'
import { chooseAssistant } from '../../src/providers/settings.js'
import { Extraction } from '../../src/job-applier/requirement.schemas.js'
import {
  acceptExtraction,
  postingSnapshot,
  requirementId,
} from '../../src/job-applier/requirements.js'
import { localSheetStore } from '../../src/job-applier/local-sheet-store.js'
import { syntheticFiles } from '../lib/fixtures/synthetic.js'
import { limitWait, usageLimitBackoffMs } from '../../src/providers/usage-limit.js'
import { documentAnswers, plainRenderer, reviewedText } from '../lib/fixtures/areas/documents.js'
import { setEnv } from '../lib/fixtures/set-env.js'
import { fakeProvider } from './fake-provider.js'
import { answerAsWorker, app, mac, type Installed, type Plan } from './setup-machine.test.js'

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

const own = { jobId: '42', document: 'eu' as const }
const asked = {
  ...{ ...own, text: input.resume },
  criteria: [{ text: 'Sell B2B', quote: 'Sell B2B', group: 'core' as const }],
}
const judged = {
  findings: [{ number: 1, status: 'missing' as const, reason: 'No sales.', quotes: [] }],
}
/** What the last line of a prompt gives the assistant. */
const givenIn = (prompt: string) =>
  JSON.parse(prompt.split('\n').find((line) => line.startsWith('{'))!) as {
    assessment?: object[]
  }

/** The two lines of the résumé, as every main one. */
function mainResumes(root: string) {
  const [summary, sales] = input.resume.split('\n')
  const line = (field: string) => `<p><span data-field="${field}"></span></p>`
  for (const name of ['', 'us-main', 'eu-enterprise']) {
    const folder = join(root, 'local/cv-editor', name)
    writeJson(join(folder, 'draft.json'), { summary, sales })
    writePrivate(
      join(folder, 'template.html'),
      `<main class="page">${line('summary')}${line('sales')}</main>`,
    )
  }
}

/** An assistant in this process, for the tests that are not about a real one's program. It gives
 * the answers of the newest plan, one to each prompt. */
function scripted(t: TestContext) {
  const prompts: string[] = []
  const plan = ({ answer }: Plan) =>
    setProviderForTests(
      fakeProvider(
        [answer].flat().map((each) => ({
          from(prompt) {
            prompts.push(prompt)
            return JSON.stringify(each)
          },
        })),
      ),
    )
  plan({ answer: [] })
  t.after(() => setProviderForTests(null))
  return { plan, prompts: () => prompts }
}

/** `checked`: the résumé was assessed as it is, so a run starts to write at once. */
async function writing(t: TestContext, installed: Installed | 'scripted', checked = true) {
  const computer =
    installed === 'scripted' ? { ...mac(t, { chatGpt: true }), ...scripted(t) } : mac(t, installed)
  const running = await app(t)
  // Its requirements were read before.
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
  if (checked) {
    const { review } = await requestAssessment(asked)
    await completeAssessment({ ...own, revision: review.revision, ...judged })
  }
  const generate = async (data = input) => {
    const { runId } = await running.start('generateReviewedDocument', data)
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

void test('ChatGPT writes, then reviews in a thread of its own, also after a new choice during the run', async (t) => {
  const { plan, prompts, generate, finished } = await writing(t, { chatGpt: true, claude: true })
  chooseAssistant('codex')
  plan({ answer: [draft, review] })
  const runId = await generate()
  while (!prompts().length) await new Promise((r) => setTimeout(r, 5))
  chooseAssistant('claude')
  const { status, output, tasks } = await finished(runId)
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

void test('a run has the résumé assessed first and gives that to every turn, also to the repair of a wrong one', async (t) => {
  const { db, plan, prompts, generate, finished } = await writing(t, 'scripted', false)
  plan({ answer: [judged, rejected, draft, review] })
  assert.equal((await finished(await generate())).status, 'completed')
  assert.match(prompts()[0], /^Review the entire supplied document/)
  assert.deepEqual(
    prompts().map((prompt) => givenIn(prompt).assessment),
    [undefined, judged.findings, judged.findings, judged.findings],
  )
  assert.deepEqual(
    prompts().map((prompt) => /previous answer was rejected/.test(prompt)),
    [false, false, true, false],
    'it is repaired once',
  )
  const saved = assessment(own)!
  assert.deepEqual([saved.text, saved.pending], [input.resume, false])
  assert.deepEqual(saved.findings, judged.findings)
  // The next run finds it, and one that is asked for already is waited for.
  assert.deepEqual(await lookForAssessment(db, input), { findings: judged.findings })
  const { revision } = (await requestAssessment(asked, undefined, 'background')).review
  assert.deepEqual(await lookForAssessment(db, input), { asked: { ...own, revision } })
})

void test('the suggestions are measured against the page, and say what does not fit', async (t) => {
  const { root, plan, prompts, generate, finished } = await writing(t, 'scripted')
  setEnv(t, { JOB_APPLIER_RENDER_BUN: process.execPath })
  writePrivate(join(root, plainRenderer.path), plainRenderer.code)
  const [summary, sales] = [
    '12 years in product.',
    'Signed five customers, who all stayed for many years.',
  ]
  const text = summary + '\n' + sales
  const editable = [
    { field: 't1', text: summary },
    { field: 't2', text: sales },
  ]
  const { revision } = (await requestAssessment({ ...asked, text })).review
  await completeAssessment({ ...own, revision, ...judged })
  const run = async (room: string, ...changes: object[]) => {
    const folder = join(root, 'local/cv-editor')
    const line = ({ field }: { field: string }) => `<p><span data-field="${field}"></span></p>`
    writeJson(join(folder, 'draft.json'), { t1: summary, t2: sales })
    writePrivate(
      join(folder, 'template.html'),
      `<main class="page" data-room="${room}">${editable.map(line).join('')}</main>`,
    )
    const [first] = draft.changes
    const [second] = review.changes
    const all = [{ ...second, field: 't1' }, ...changes]
    plan({
      answer: [
        { ...draft, changes: [{ ...first, field: 't1' }] },
        { ...review, changes: all },
      ],
    })
    const { status, output } = await finished(
      await generate({ ...input, resume: text, editable, lines: ['t1', 't2'], maxPages: 1 }),
    )
    assert.equal(status, 'completed')
    const turns = prompts().splice(0)
    const given = turns.map((prompt) => JSON.parse(prompt.split('\n').at(-1)!))
    return { ...Proposal.parse(output), turns, given }
  }
  const fixOf = ({ overview }: Pick<z.infer<typeof Proposal>, 'overview'>) =>
    typeof overview === 'object' ? overview.fix : ''
  const trim = {
    ...{ field: 't2', text: 'Signed five customers.', reason: 'Saves a line.' },
    ...{ requirementIds: [], adds: 'wording' },
  }
  // The page is full. The draft takes a line more, and the review pays for it with a shorter one.
  const fits = await run('3', trim)
  assert.deepEqual(
    fits.given.map(({ page, draftPage }) => [page.linesLeft, draftPage?.linesLeft]),
    [
      [0, undefined],
      [0, -1],
    ],
  )
  assert.ok(fits.turns.every((prompt) => prompt.includes('# Page limit')))
  assert.equal(fixOf(fits), review.overview.fix)
  const reasons = Object.fromEntries(fits.changes.map(({ field, reason }) => [field, reason]))
  assert.match(reasons.t1!, /only if you also accept the shorter “Signed five customers/)
  assert.equal(reasons.t2, trim.reason)
  const needed = fits.changes.filter(({ forPage }) => forPage).map(({ field }) => field)
  assert.deepEqual(needed, ['t2'])
  // Without one it is offered all the same, and the overview says what is wrong with it.
  const over = await run('3')
  assert.match(fixOf(over), /it still runs 1 line over one page\.$/)
  assert.equal(over.changes[0].reason, review.changes[0].reason)
  // A page that cannot be measured stops nothing. The writer still hears of the limit.
  const unmeasured = await run('none')
  assert.match(unmeasured.turns[0], /at most 1 page\./)
  assert.equal(fixOf(unmeasured), review.overview.fix)
})

void test('accepted suggestions bring their assessment once the résumé says just what was reviewed', async (t) => {
  const { root, plan, prompts, generate, finished, run } = await writing(t, 'scripted')
  mainResumes(root)
  plan({ answer: [draft, review] })
  const runId = await generate()
  assert.equal((await finished(runId)).status, 'completed')
  const [summary, sales] = input.resume.split('\n')
  const save = (changes: Record<string, string[]>, expectedVersion?: string) => {
    const decisions = [{ field: 'summary', run: runId, reopen: false, action: 'accept' }]
    const edit = { region: 'eu', jobId: '42', changes, decisions, expectedVersion }
    return run('saveResume', edit) as Promise<{ version: string }>
  }
  const { version } = await run('getResume', { region: 'eu', jobId: '42' }).then(
    (now) => now as { version: string },
  )
  // Another line changed too, so nobody judged this text.
  const other = await save(
    { summary: [summary, reviewedText], sales: [sales, 'Signed six customers.'] },
    version,
  )
  assert.equal(assessment(own)?.text, input.resume)
  const same = await save(
    { summary: [summary, reviewedText], sales: ['Signed six customers.', sales] },
    other.version,
  )
  const saved = assessment(own)!
  assert.deepEqual([saved.text, saved.version], [reviewedText + '\n' + sales, same.version])
  assert.deepEqual(saved.findings, review.validation.findings)
  assert.equal(prompts().length, 2)
})

void test('earlier lines are kept once at launch, and never while the person still types', async (t) => {
  const { root, db, run, over, workflows, pauses } = await writing(t, 'scripted')
  mainResumes(root)
  await importJobs(db)
  const write = async (text: string) => {
    const { fields, version } = await resume('eu', undefined, root, '42')
    const changes = { sales: [fields.sales, text] }
    await resume('eu', changes, root, '42', version)
    await recordEdit(db, { jobId: '42', region: 'eu', atMs: Date.now(), changes, decisions: [] })
  }
  const kept = () => db.selectFrom('jobApplierApprovedLines').select(['field', 'text']).execute()
  await write('Signed six customers.')
  pauses.held = true
  await run('fillApprovedLines', undefined)
  await pauses.reached()
  await write('Signed six cust')
  await pauses.next()
  await pauses.reached()
  assert.deepEqual(await kept(), [])
  await write('Signed seven customers.')
  await pauses.next()
  await pauses.reached()
  pauses.held = false
  await pauses.next()
  const runs = await workflows.listRuns({ workflowName: 'keepApprovedLines' })
  assert.equal((await over(runs[0].id)).status, 'completed')
  assert.deepEqual(await kept(), [{ field: 'sales', text: 'Signed seven customers.' }])
  await run('fillApprovedLines', undefined)
  assert.equal((await workflows.listRuns({ workflowName: 'keepApprovedLines' })).length, 1)
})

void test('an export stays approved when saving its lines fails, for both documents', async (t) => {
  const { root, db, run, over, workflows } = await writing(t, 'scripted')
  mainResumes(root)
  await importJobs(db)
  const { fields, version } = await resume('eu', undefined, root, '42')
  await resume('eu', { sales: [fields.sales, 'Signed six customers.'] }, root, '42', version)
  const letter = 'I signed six customers in my first year there.'
  writeJson(join(applicationFolder('42'), 'cover-letter.json'), { region: 'EU', text: letter })
  for (const document of ['resume', 'letter'] as const) {
    const place = { jobId: '42', document, region: 'eu' as const }
    await recordExport(db, place, currentDocument(place, jobApplierPaths())!.version)
  }
  const last = async () => {
    const [{ id }] = await workflows.listRuns({ workflowName: 'keepApprovedLines' })
    return (await over(id)).status
  }
  await db.schema.alterTable('jobApplierLineApprovals').renameTo('gone').execute()
  await run('keepLinesSoon', { jobId: '42' })
  assert.equal(await last(), 'failed')
  await db.schema.alterTable('gone').renameTo('jobApplierLineApprovals').execute()
  // By now two résumés for one kind of role are finished, so the same step asks for rules.
  addSimilarJob(root)
  await importJobs(db)
  const { title } = (await trackedJob(db, '43'))!
  await saveJobSearch(db, { roles: [title] })
  const decided = { resume: 'eu' as const, atMs: 1 }
  const edit = { kind: 'edit' as const, field: 'sales', section: 'bullet' as const }
  for (const jobId of ['42', '43'])
    await db
      .insertInto('jobApplierLearningEvents')
      .values([
        { ...decided, ...edit, jobId, textBefore: 'Before', textAfter: 'After ' + jobId },
        { ...decided, jobId, kind: 'completed' },
      ])
      .execute()
  // The next launch.
  await run('fillApprovedLines', undefined)
  assert.equal(await last(), 'completed')
  const [asked, ...more] = await workflows.listRuns({ workflowName: 'suggestRules' })
  assert.deepEqual([asked.input, more.length], [{ resume: 'eu', personGroup: null }, 0])
  const kept = await db
    .selectFrom('jobApplierApprovedLines as l')
    .innerJoin('jobApplierLineApprovals as a', 'a.lineId', 'l.lineId')
    .select(['l.text', 'a.how'])
    .execute()
  for (const text of ['Signed six customers.', letter])
    assert.ok(
      kept.some((line) => line.text === text && line.how === 'exported'),
      text,
    )
})

function addSimilarJob(root: string) {
  const file = join(root, 'outputs/opportunity-scout/jobs.json')
  const jobs = readJson<Record<string, object>>(file, {})
  writeJson(file, { ...jobs, 43: { ...jobs[42], id: '43', company: 'Zorblatt', versions: [] } })
}
/** A line approved for job 43, with every requirement it was matched to there. */
async function approvedElsewhere(
  { db, root }: Awaited<ReturnType<typeof writing>>,
  shows: string[],
) {
  mainResumes(root)
  addSimilarJob(root)
  await importJobs(db)
  const key = { jobId: '43', region: 'eu' as const, field: 'summary' }
  const text = 'Closed deals with nine companies.'
  const { lineId } = await db
    .insertInto('jobApplierApprovedLines')
    .values({ ...key, section: 'summary', place: '', text })
    .returning('lineId')
    .executeTakeFirstOrThrow()
  await db
    .insertInto('jobApplierLineApprovals')
    .values({ lineId, how: 'written', atMs: 1 })
    .execute()
  const matches = shows.map((requirement) => ({
    ...{ lineId, requirementId: requirementId(requirement), requirement },
    ...{ importance: 'core' as const, status: 'covered' as const },
  }))
  await db.insertInto('jobApplierApprovedMatches').values(matches).execute()
  return text
}
const alike = (earlier: string) => ({
  matches: [{ requirement: 'R1', earlier, relation: 'same', part: '', reason: 'Both sell.' }],
})

void test('a run compares the requirements once, and looks an earlier résumé up only when asked', async (t) => {
  const kit = await writing(t, 'scripted')
  const text = await approvedElsewhere(kit, ['Win company customers'])
  kit.plan({ answer: [alike('E2'), alike('E1'), draft, review] })
  assert.equal((await kit.finished(await kit.generate())).status, 'completed')
  const offers = () =>
    kit.prompts().map((prompt) => {
      const { approvedLines } = givenIn(prompt) as { approvedLines?: object[] }
      return approvedLines?.map((each) => [
        (each as { text: string }).text,
        (each as { ranks: number[] }).ranks,
      ])
    })
  assert.match(kit.prompts()[1], /previous answer was rejected/)
  assert.deepEqual(offers().slice(2), [[[text, [1]]], [[text, [1]]]])
  kit.plan({ answer: [draft, review] })
  assert.equal((await kit.finished(await kit.generate())).status, 'completed')
  assert.equal(kit.prompts().length, 6, 'nothing is compared twice')

  // Once the résumé of that line is saved as it was sent, the writer can ask for it, in one more task.
  const page = [text, 'Led a team of six.'].map((each, i) => `<p data-field="t${i}">${each}</p>`)
  const snapshot = {
    ...{ region: 'eu', resume: `<main class="page">${page.join('')}</main>`, pages: [] },
    ...{ letter: '', letterVersion: '' },
  }
  await kit.db
    .insertInto('jobApplierSubmissions')
    .values({ jobId: '43', submittedAt: '2026-10-01', snapshotJson: JSON.stringify(snapshot) })
    .execute()
  const { lineId } = await kit.db
    .selectFrom('jobApplierApprovedLines')
    .select('lineId')
    .executeTakeFirstOrThrow()
  const atMs = Date.parse('2026-10-01')
  await kit.db
    .insertInto('jobApplierLineApprovals')
    .values({ lineId, how: 'submitted', atMs })
    .execute()
  kit.plan({ answer: [{ lookUp: ['A1'] }, draft, review] })
  const asking = await kit.finished(await kit.generate())
  assert.equal(asking.status, 'completed')
  assert.ok(asking.tasks.every(({ prompt }) => prompt === null))
  const lookedUp = kit
    .prompts()
    .slice(6)
    .map((prompt) => (givenIn(prompt) as { lookedUp?: object[] }).lookedUp)
  const whole = {
    lines: ['A1'],
    approval: 'submitted 2026-10-01',
    text: text + '\nLed a team of six.',
  }
  assert.deepEqual(
    lookedUp.map((each) => each?.map(({ from: _, ...rest }: { from?: string }) => rest)),
    [undefined, [whole], [whole]],
  )
  assert.match(kit.prompts()[6], /"lookUp":\["A1"\]/)
  assert.doesNotMatch(kit.prompts()[7], /may first ask/)
})

void test('a long list is compared in parts, and one that fails shows as failed', async (t) => {
  const kit = await writing(t, 'scripted')
  await approvedElsewhere(
    kit,
    Array.from({ length: 101 }, (_, i) => 'Made-up requirement number ' + i),
  )
  const compare = async () => {
    const { runId } = await kit.start('compareRequirements', { jobId: '42' })
    return (await kit.over(runId)).status
  }
  const table = async () => {
    const asked = { jobId: '42', document: 'resume' }
    const { comparison, rows } = RequirementLines.parse(
      await kit.run('readRequirementLines', asked),
    )
    return [comparison, rows.filter(({ number }) => number).map(({ status }) => status)]
  }
  assert.deepEqual(await table(), ['pending', ['none']], 'nothing is guessed meanwhile')
  kit.plan({ answer: [{ matches: [] }, { matches: 'none' }, { matches: 'none' }] })
  const { runId } = await kit.start('compareRequirements', { jobId: '42' })
  assert.equal((await kit.over(runId)).status, 'failed')
  // As the app does it: the run is found by its job.
  const runKey = JSON.stringify(['compareRequirements', '42'])
  await kit.db.insertInto('jobApplierRunKeys').values({ runKey, runId }).execute()
  assert.deepEqual(await table(), ['failed', ['none']])
  // The part that was saved is not asked again.
  kit.plan({ answer: [alike('E1')] })
  assert.equal(await compare(), 'completed')
  assert.equal(kit.prompts().length, 4)
  const asked = kit.prompts().map((prompt) => {
    const { earlier } = givenIn(prompt) as { earlier?: object[] }
    return earlier?.length
  })
  assert.deepEqual(asked, [100, 1, 1, 1])
  assert.deepEqual(await table(), ['done', ['similar']])
  const view = await kit.run('readRequirementComparison', { jobId: '42' })
  assert.deepEqual(view, { jobId: '42', state: 'done', open: 0, problem: null })
})

void test('without an assessment the run goes on, and its history shows the failure', async (t) => {
  const { plan, prompts, generate, finished, workflows } = await writing(t, 'scripted', false)
  const wrong = { findings: [] }
  plan({ answer: [wrong, wrong, draft, review] })
  const runId = await generate()
  assert.equal((await finished(runId)).status, 'completed')
  assert.equal(givenIn(prompts().at(-1)!).assessment, undefined)
  assert.equal(assessment(own), null)
  const steps = await workflows.getRunHistory(runId)
  const failed = steps.filter(({ status }) => status === 'failed').map(({ stepName }) => stepName)
  assert.deepEqual([...new Set(failed)], ['Save the coverage'])
})

void test('a saved résumé rule reaches both turns, and what it changed is recorded', async (t) => {
  const { db, root, plan, prompts, generate, finished } = await writing(t, 'scripted')
  // Recording looks the changed field up in the main résumé's template.
  mainResumes(root)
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
