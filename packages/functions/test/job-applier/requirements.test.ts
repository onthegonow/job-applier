import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { sql } from 'kysely'
import type { z } from 'zod'
import { Extraction } from '../../src/job-applier/requirement.schemas.js'
import {
  acceptExtraction,
  extractionPrompt,
  getReviewedRequirements,
  postingSnapshot,
  rankingRole,
  requirementId,
  RefusedExtraction,
} from '../../src/job-applier/requirements.js'
import {
  googleSheetsGateway,
  type GoogleSheetsGateway,
} from '../../src/job-applier/google-sheets.js'
import {
  applicationFolder,
  loadCatalog,
  jobApplierPaths,
  writeJson,
  writePrivate,
} from '../../src/job-applier/storage.js'
import { requestAssessment } from '../../src/job-applier/assessment.js'
import { unreachable, type TaskError } from '../../src/providers/contract.js'
import { reviewLost } from '../../src/job-applier/codex-queue.js'
import { setProviderForTests } from '../../src/providers/registry.js'
import { localApp, until } from '../lib/fixtures/local-app.js'
import { fakeProvider, type FakeReply } from '../providers/fake-provider.js'

function syntheticSheets() {
  const values: unknown[][] = [
    [
      'Requirement ID',
      'Requirement',
      'Category',
      'Job IDs',
      'Source quotes',
      'Source URLs',
      'Last seen',
    ],
  ]
  const gateway: GoogleSheetsGateway = {
    read: async () => structuredClone(values),
    write: async (updates) => {
      for (const update of updates) {
        const row = Number(update.range.match(/!A(\d+)/)?.[1])
        values[row - 1] = update.values[0]!
      }
    },
  }
  return { gateway, values }
}

function syntheticJobs() {
  const root = mkdtempSync(join(tmpdir(), 'job-requirements-'))
  const paths = jobApplierPaths(root)
  const jobs = Object.fromEntries(
    ['42', '43', '44'].map((id) => [
      id,
      {
        company: 'Fixture',
        title: 'Engineer',
        url: 'https://www.linkedin.com/jobs/view/' + id + '/',
        versions: [{ path: 'archive/' + id + '/job.html', saved: '2026-10-25' }],
      },
    ]),
  )
  writeJson(join(paths.opportunities, 'jobs.json'), jobs)
  for (const [id, quote] of [
    ['42', 'Led 2 squads.'],
    ['43', 'Managed 2 delivery teams.'],
    ['44', 'Led 3 squads.'],
  ]) {
    writePrivate(
      join(paths.opportunities, 'archive', id!, 'job.html'),
      '<article><ul><li>' + quote + '</li></ul></article>',
    )
  }
  return { root, paths }
}

type Found = Partial<z.infer<typeof Extraction>['requirements'][number]> & { text: string }
/** Saves an assistant's answer about the posting as it is now. */
const accept = (
  gateway: GoogleSheetsGateway,
  jobId: string,
  requirements: Found[],
  paths: ReturnType<typeof jobApplierPaths>,
) =>
  acceptExtraction(
    gateway,
    {
      jobId,
      sourceHash: postingSnapshot(jobId, paths).sourceHash,
      extraction: Extraction.parse({
        requirements: requirements.map((r) => ({
          ...{ quote: r.text, kind: 'qualification', importance: 'required', priority: 'P2' },
          ...r,
        })),
      }),
    },
    paths,
  )

void test('reuses equivalent requirements and retains exact job-specific evidence', async (t) => {
  const { root, paths } = syntheticJobs()
  t.after(() => rmSync(root, { force: true, recursive: true }))
  const { gateway, values } = syntheticSheets()
  await accept(gateway, '42', [{ text: 'Led 2 squads.' }], paths)
  await accept(gateway, '42', [{ text: 'A second answer changes nothing.' }], paths)
  const existingId = String(values[1]![0])
  await accept(gateway, '43', [{ text: 'Managed 2 delivery teams.', existingId }], paths)
  assert.equal(values.length, 2)
  const first = await getReviewedRequirements(gateway, '42', paths)
  const second = await getReviewedRequirements(gateway, '43', paths)
  assert.equal(first.requirements[0]?.id, second.requirements[0]?.id)
  assert.equal(first.requirements[0]?.quote, 'Led 2 squads.')
  assert.equal(second.requirements[0]?.quote, 'Managed 2 delivery teams.')
  writePrivate(
    join(paths.opportunities, 'archive/42/job.html'),
    '<article>Changed requirement.</article>',
  )
  assert.equal((await getReviewedRequirements(gateway, '42', paths)).status, 'stale')
})

void test('fabricated evidence, no evidence and wrong headers produce zero writes', async (t) => {
  const { root, paths } = syntheticJobs()
  t.after(() => rmSync(root, { force: true, recursive: true }))
  const { gateway, values } = syntheticSheets()
  const invented = [{ text: 'Led 2 squads.' }, { text: 'Lead teams', quote: 'An invented quote.' }]
  await assert.rejects(accept(gateway, '42', invented, paths), RefusedExtraction)
  await assert.rejects(accept(gateway, '42', [], paths), RefusedExtraction)
  assert.equal(values.length, 1)
  values[0]![0] = 'Incorrect header'
  await assert.rejects(
    accept(gateway, '42', [{ text: 'Led 2 squads.' }], paths),
    /seven Job Requirements columns/,
  )
})

void test('a quote copied with plain signs is saved with the posting’s own', async (t) => {
  const { root, paths } = syntheticJobs()
  t.after(() => rmSync(root, { force: true, recursive: true }))
  const { gateway } = syntheticSheets()
  const own = 'You’ve run “night” shifts – alone.'
  writePrivate(join(paths.opportunities, 'archive/42/job.html'), `<article>${own}</article>`)
  const copied = { text: 'Night shifts', quote: 'You\'ve run "night" shifts - alone.' }
  await accept(gateway, '42', [copied], paths)
  const { requirements } = await getReviewedRequirements(gateway, '42', paths)
  assert.equal(requirements[0]?.quote, own)
})

void test('uses fixed Google endpoints and raw Sheets values', async () => {
  const requests: { url: string; init?: RequestInit }[] = []
  const mock = (async (url: string, init?: RequestInit) => {
    requests.push({ url, init })
    return Response.json({ values: [['x']] })
  }) as typeof fetch
  const gateway = googleSheetsGateway('synthetic-token', 'synthetic-sheet-id', mock)
  await gateway.read("'Job Requirements'!A1:G")
  await gateway.write([{ range: "'Job Requirements'!B2", values: [['=raw']] }])
  assert.match(
    requests[0]!.url,
    /^https:\/\/sheets\.googleapis\.com\/v4\/spreadsheets\/synthetic-sheet-id/,
  )
  assert.equal(JSON.parse(requests[1]!.init!.body as string).valueInputOption, 'RAW')
})

void test('rank is job-specific, survives reopening, preserves shared evidence and rejects stale reorders', async (t) => {
  const { root, paths } = syntheticJobs()
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const { gateway } = syntheticSheets()
  const { editorRequirements, rankRequirements } =
    await import('../../src/job-applier/requirements.js')
  for (const jobId of ['42', '43'])
    writePrivate(
      join(paths.opportunities, 'archive', jobId, 'job.html'),
      '<article><h2>Qualifications</h2><ul><li>Own delivery.</li><li>Must manage two PMs.</li></ul></article>',
    )
  const offline = await editorRequirements(gateway, '42', paths)
  assert.equal(offline.requirements[0].text, 'Own delivery.')
  const order = offline.requirements.map((r) => r.id)
  const first = {
    jobId: '42',
    sourceHash: offline.sourceHash,
    previous: order,
    order: order.slice().reverse(),
  }
  const updated = await rankRequirements(gateway, first, paths)
  assert.equal(updated.requirements[0].text, 'Must manage two PMs.')
  await rankRequirements(gateway, first, paths)
  await assert.rejects(
    rankRequirements(gateway, { ...first, previous: order, order }, paths),
    /another editor/,
  )
  await assert.rejects(
    rankRequirements(gateway, { ...first, order: [order[0], order[0]] }, paths),
    /changed/,
  )
  for (const id of ['42', '43']) {
    await accept(gateway, id, offline.requirements, paths)
  }
  assert.deepEqual(
    (await getReviewedRequirements(gateway, '42', paths)).requirements.map((r) => r.id),
    first.order,
  )
  assert.deepEqual(
    (await getReviewedRequirements(gateway, '43', paths)).requirements.map((r) => r.id),
    order,
  )
  assert.deepEqual(
    (await getReviewedRequirements(gateway, '42', paths)).requirements.map((r) => r.rank),
    [1, 2],
  )
  await assert.rejects(rankRequirements(gateway, { ...first, sourceHash: 'bad' }, paths), /changed/)
})

void test('priorities group the list, follow the person and reach jobs that were read before', async (t) => {
  const { root, paths } = syntheticJobs()
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const { gateway, values } = syntheticSheets()
  const { editorRequirements, extractionContext, rankRequirements } =
    await import('../../src/job-applier/requirements.js')
  const names = ['Alpha', 'Bravo', 'Cocoa', 'Delta', 'Eagle', 'Flint']
  const posting = `<article><ul>${names.map((name) => `<li>${name}</li>`).join('')}</ul></article>`
  for (const id of ['42', '43'])
    writePrivate(join(paths.opportunities, 'archive', id, 'job.html'), posting)
  const shown = async (jobId: string) =>
    (await editorRequirements(gateway, jobId, paths)).requirements
      .map((r) => r.text[0] + r.priority!.slice(1))
      .join(' ')
  const move = async (jobId: string, name: string, priority: 'P1' | 'P2' | 'P3') => {
    const { sourceHash, requirements } = await editorRequirements(gateway, jobId, paths)
    const order = requirements.map((r) => r.id)
    const moved = { id: requirements.find((r) => r.text === name)!.id, priority }
    await rankRequirements(gateway, { jobId, sourceHash, previous: order, order, moved }, paths)
  }
  const answer = (given: string) =>
    given.split(' ').map((each) => ({
      text: names.find((name) => name.startsWith(each[0]!))!,
      priority: ('P' + each[1]) as 'P1' | 'P2' | 'P3',
    }))

  // A long list that is nearly all P1 tells nothing apart, so its later half drops.
  await accept(gateway, '42', answer('A1 B3 C1 D1 E1 F1'), paths)
  assert.equal(await shown('42'), 'A1 C1 D1 E2 F2 B3')
  await move('42', 'Bravo', 'P1')
  await move('42', 'Alpha', 'P3')
  assert.equal(await shown('42'), 'C1 D1 B1 E2 F2 A3')

  // Read before there were priorities: the order stands, and only what the person moved is theirs.
  await accept(gateway, '43', answer('F1 E1 D1 C2 B2 A3'), paths)
  for (const row of values.slice(1))
    row[4] = JSON.stringify(
      JSON.parse(String(row[4])).map(
        ({ priority, ...source }: { jobId: string; priority: string }) =>
          source.jobId === '43' ? source : { ...source, priority },
      ),
    )
  assert.equal(await shown('43'), 'F1 E1 D2 C2 B3 A3')
  await move('43', 'Alpha', 'P1')
  assert.equal(await shown('43'), 'F1 E1 A1 D2 C2 B3')
  const before = await editorRequirements(gateway, '43', paths)
  assert.equal(before.prioritized, false)
  const context = await extractionContext(gateway, '43', paths)
  assert.deepEqual(
    new Set(context.catalog.map(({ id }) => id)),
    new Set(before.requirements.map(({ id }) => id)),
  )
  const judged = (given: string) =>
    answer(given).map((r) => ({
      ...r,
      existingId: before.requirements.find(({ text }) => text === r.text)!.id,
    }))
  await assert.rejects(accept(gateway, '43', judged('A3 B1'), paths), RefusedExtraction)
  await accept(gateway, '43', judged('B1 C3 D2 E3 F2 A3'), paths)
  assert.equal(await shown('43'), 'A1 B1 F2 D2 E3 C3')
  const after = await editorRequirements(gateway, '43', paths)
  assert.equal(after.prioritized, true)
  const kept = (view: typeof after) =>
    view.requirements.map(({ id, text, quote }) => [id, text, quote].join()).sort()
  assert.deepEqual(kept(after), kept(before))

  // An order of the whole list, from before there were groups, stays exactly as it is.
  const ids = after.requirements.map((r) => r.id).reverse()
  writeJson(join(applicationFolder('43', paths), 'requirement-order.json'), {
    ...{ sourceHash: after.sourceHash, ids, quotes: [] },
  })
  assert.equal(await shown('43'), 'C1 E1 D2 F2 B3 A3')
})

const nurse = {
  roles: ['Registered Nurse', 'Nurse Educator'],
  targets: ['Registered Nurse', 'Nurse Educator'].map((name) => ({ name, titles: [name] })),
  industries: [],
  locations: [],
  workplaces: [],
  keywords: ['Intensive care'],
  exclude: [],
  queries: [],
}

void test('offline extraction puts what names the job or a saved keyword first', async (t) => {
  const { root, paths } = syntheticJobs()
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const { gateway } = syntheticSheets()
  const { editorRequirements } = await import('../../src/job-applier/requirements.js')
  const jobs = loadCatalog(paths)
  jobs['42'].title = 'Senior Registered Nurse'
  writeJson(join(paths.opportunities, 'jobs.json'), jobs)
  writePrivate(
    join(paths.opportunities, 'archive', '42', 'job.html'),
    '<article><h2>Qualifications</h2><ul><li>Must have five years of experience.</li><li>Active nurse licence.</li><li>Worked in intensive care.</li></ul></article>',
  )
  const order = async (search?: typeof nurse) =>
    (await editorRequirements(gateway, '42', paths, search)).requirements.map((r) =>
      r.text.split(' ').at(-1),
    )
  assert.deepEqual(await order(nurse), ['licence.', 'care.', 'experience.'])
  assert.deepEqual(await order(), ['licence.', 'experience.', 'care.'])
  // Each sentence of a job somebody told about counts, as it has no list of requirements.
  jobs['43'].told = true
  writeJson(join(paths.opportunities, 'jobs.json'), jobs)
  const told = '<article><p>We need a nurse for our ward. You lead a team.</p></article>'
  writePrivate(join(paths.opportunities, 'archive', '43', 'job.html'), told)
  const { requirements } = await editorRequirements(gateway, '43', paths)
  assert.deepEqual(
    requirements.map(({ text }) => text),
    ['We need a nurse for our ward.', 'You lead a team.'],
  )
})

void test('the first manual ordering supplies one private example to the extraction', async (t) => {
  const { root, paths } = syntheticJobs()
  const other = syntheticJobs()
  t.after(() => {
    for (const dir of [root, other.root]) rmSync(dir, { recursive: true, force: true })
  })
  const { gateway } = syntheticSheets()
  const { editorRequirements, rankRequirements, extractionContext } =
    await import('../../src/job-applier/requirements.js')
  for (const job of ['42', '44'])
    writePrivate(
      join(paths.opportunities, 'archive', job, 'job.html'),
      '<article><h2>Qualifications</h2><ul><li>Own the roadmap.</li><li>Build clinical workflows.</li><li>Write clearly.</li></ul></article>',
    )
  async function reverse(jobId: string) {
    const view = await editorRequirements(gateway, jobId, paths)
    const previous = view.requirements.map((r) => r.id)
    return rankRequirements(
      gateway,
      { jobId, sourceHash: view.sourceHash, previous, order: previous.slice().reverse() },
      paths,
    )
  }
  const example = async () => (await extractionContext(gateway, '43', paths)).rankingExample
  assert.equal(await example(), undefined)
  const initial = await reverse('42')
  assert.deepEqual(
    (await example())?.orderedRequirements,
    initial.requirements.map((r) => r.quote),
  )
  assert.equal((await extractionContext(gateway, '42', paths)).rankingExample, undefined)
  const refined = await reverse('42')
  await reverse('44')
  const expected = {
    title: 'Engineer',
    orderedRequirements: refined.requirements.map((r) => r.quote),
  }
  assert.deepEqual(await example(), expected)
  assert.equal((await extractionContext(gateway, '43', other.paths)).rankingExample, undefined)
  const context = await extractionContext(gateway, '43', paths)
  assert.match(extractionPrompt(context), /"rankingExample":\{"title":"Engineer"/)
})

void test('ranking examples follow the person’s role types and stay apart by level', async (t) => {
  const role = (title: string) => rankingRole(title, nurse.targets)
  assert.equal(role('Sr. Registered Nurse, ICU'), role('Registered Nurse (Senior) – Nights'))
  const titles = [
    'Registered Nurse',
    'Senior Registered Nurse',
    'Registered Nurse Manager',
    'Registered Nurse Intern',
    'Nurse Educator',
    'Electrician',
    'Sales Manager',
  ]
  assert.equal(new Set(titles.map(role)).size, titles.length)
  assert.equal(role('Manager, Sales'), role('Sales Manager'))
  assert.notEqual(role('Regional Sales Manager'), role('Sales Manager'))

  const { root, paths } = syntheticJobs()
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const { gateway } = syntheticSheets()
  const { editorRequirements, rankRequirements, extractionContext } =
    await import('../../src/job-applier/requirements.js')
  const jobs = loadCatalog(paths)
  jobs['42'].title = 'Registered Nurse'
  jobs['43'].title = 'Registered Nurse, Nights'
  jobs['44'].title = 'Registered Nurse Manager'
  writeJson(join(paths.opportunities, 'jobs.json'), jobs)
  writePrivate(
    join(paths.opportunities, 'archive', '42', 'job.html'),
    '<article><h2>Qualifications</h2><ul><li>Chart care.</li><li>Write clearly.</li></ul></article>',
  )
  const view = await editorRequirements(gateway, '42', paths, nurse)
  const previous = view.requirements.map((r) => r.id)
  const order = previous.slice().reverse()
  const { sourceHash } = view
  await rankRequirements(gateway, { jobId: '42', sourceHash, previous, order }, paths, nurse)
  const example = async (id: string) =>
    (await extractionContext(gateway, id, paths, nurse)).rankingExample?.title
  assert.equal(await example('43'), 'Registered Nurse')
  assert.equal(await example('44'), undefined)
  assert.doesNotMatch(
    JSON.stringify(await extractionContext(gateway, '44', paths, nurse)),
    /rankingExample|single demonstration/,
  )
})

/** The real app with one posting, job 42, and an assistant that gives these answers in turn. */
async function reading(t: TestContext, script: FakeReply[]) {
  const host = await localApp(t, { synthetic: true, assistant: 'process.exit(0)' })
  const [version] = loadCatalog(host.paths)['42'].versions
  const file = join(host.paths.opportunities, version!.path)
  writePrivate(file, '<article><p><b>We Expect</b></p><p>Lead two zeppelins.</p></article>')
  const provider = fakeProvider(script)
  setProviderForTests(provider)
  t.after(() => setProviderForTests(null))
  await host.start()
  const ask = (path: string, more = {}) =>
    host.post('/editor/requirements/' + path, { jobId: '42', ...more })
  const ended = () =>
    until('the end of the reading', async () => {
      const now = await ask('extraction')
      return now.state !== 'working' && now
    })
  return {
    ...host,
    provider,
    ended,
    launch: () => host.start(),
    start: (again?: boolean) => ask('extract', { again }),
    read: () => ask('extraction'),
  }
}
const found = (quote: string, existingId?: string): FakeReply => ({
  answer: JSON.stringify({
    requirements: [
      {
        ...{ text: 'Leads two crews', quote, existingId, priority: 'P1' },
        ...{ kind: 'qualification', importance: 'required' },
      },
    ],
  }),
})
const quota: TaskError = { code: 'quota', message: 'Limit.', effects: 'none' }

void test('a reading waits out a limit, is asked again after a made-up quote, and runs once', async (t) => {
  const answers = [{ error: quota }, found('Lead nine zeppelins.'), found('Lead two zeppelins.')]
  const app = await reading(t, answers)
  assert.equal((await app.read()).state, 'none')
  const [first, second] = await Promise.all([app.start(), app.start()])
  assert.equal(first.extraction.runId, second.extraction.runId)
  const { state, count, problem } = await app.ended()
  assert.deepEqual({ state, count, problem }, { state: 'done', count: 1, problem: null })
  assert.equal((await app.start()).started, false)
  assert.equal((await app.runs.listRuns({ workflowName: 'extractRequirements' })).length, 1)
  assert.deepEqual(
    app.provider.calls.map(({ prompt }) => /earlier answer was refused/.test(prompt)),
    [false, false, true],
  )
  const { rows } = await sql`select data,result from workflow_step`.execute(app.db)
  assert.doesNotMatch(JSON.stringify(rows), /zeppelins|crews/)
})

void test('a reading that is wrong twice saves nothing, says why and can be started again', async (t) => {
  const wrong = found('Lead nine zeppelins.')
  const none = { answer: JSON.stringify({ requirements: [] }) }
  const right = found('Lead two zeppelins.')
  const prioritized = found('Lead two zeppelins.', requirementId('Leads two crews'))
  const app = await reading(t, [wrong, wrong, none, none, right, prioritized])
  await app.start()
  const failed = await app.ended()
  assert.deepEqual([failed.state, failed.count], ['failed', 0])
  assert.match(failed.problem, /not in the job description/)
  assert.equal(app.provider.calls.length, 2)
  assert.equal((await app.start()).started, true)
  // Two answers without any mean that the posting has none. Only the person has it read again.
  assert.deepEqual([(await app.ended()).state, (await app.read()).count], ['done', 0])
  assert.equal((await app.start()).started, false)
  assert.equal((await app.start(true)).started, true)
  assert.equal((await app.ended()).count, 1)

  // One read before there were priorities gets them only when it is asked for, and stays usable.
  assert.equal((await app.start(true)).started, false)
  const priority = String.raw`,\"priority\":\"P1\"`
  await sql`update job_applier_catalog_rows set cells_json=replace(cells_json,${priority},'')`.execute(
    app.db,
  )
  const { state, count, prioritized: done } = await app.ended()
  assert.deepEqual([state, count, done], ['done', 1, false])
  assert.equal((await app.start()).started, false)
  assert.equal((await app.start(true)).started, true)
  const { count: kept, prioritized: now } = await app.ended()
  assert.deepEqual([kept, now], [1, true])
  assert.match(app.provider.calls.at(-1)!.prompt, /Set the priority of each/)
})

void test('a job the person took up is read by itself, also after a crash, but not without end', async (t) => {
  const right = found('Lead two zeppelins.')
  const wrong = found('Lead nine zeppelins.')
  const app = await reading(t, [right, wrong, wrong])
  const check = async () => {
    await app.schedule('recoverRequirements')
    return (await app.read()).state
  }
  const all = () => app.runs.listRuns({ workflowName: 'extractRequirements' })
  const own = (name: string) => join(applicationFolder('42', app.paths), name)
  await sql`update job_applier_jobs set archived=1 where job_id='42'`.execute(app.db)
  await sql`delete from job_applier_catalog_rows where tab='Job Requirements'`.execute(app.db)
  // Nothing of the person's own is there yet, then something that a reading would leave behind.
  assert.equal(await check(), 'none')
  writeJson(own('review.json'), {})
  writeJson(own('requirement-order.json'), { sourceHash: '', ids: [], quotes: [] })
  assert.equal(await check(), 'none')
  rmSync(own('requirement-order.json'))

  // Killed before the run exists, and again while the assistant is asked.
  const unborn = app.dieStarting('extractRequirements')
  void app.schedule('recoverRequirements').catch(() => {})
  await unborn
  await app.kill()
  assert.equal((await all()).length, 0)
  const asked = app.dieAt('startExtractionTask', 'after')
  await app.launch()
  await asked
  await app.kill()
  await app.launch()
  assert.equal((await app.ended()).count, 1)
  await Promise.all([check(), check()])
  assert.equal((await all()).length, 1)

  // Another posting makes that old. Two wrong answers wait for the person.
  const [version] = loadCatalog(app.paths)['42'].versions
  writePrivate(
    join(app.paths.opportunities, version!.path),
    '<article><p>We now pay more. Lead two zeppelins.</p></article>',
  )
  assert.equal(await check(), 'working')
  assert.equal((await app.ended()).state, 'failed')
  assert.equal(await check(), 'failed')
  assert.equal((await all()).length, 2)
  // One that Pikku gave up after crashes goes on.
  const lost = JSON.stringify({ message: "Workflow step 'x' lost its worker on every attempt" })
  await sql`update workflow_runs set error=${lost} where status='failed'`.execute(app.db)
  assert.equal(await check(), 'working')
  // One without an answer is asked again after an hour, and uses up no try when the Mac was asleep
  // or offline. The stand-in leaves no task behind, so this is the row that the real queue would.
  const unanswered = async (minutesAgo: number, message = 'The task took too long.') => {
    const { runId } = await app.ended()
    const then = new Date(Date.now() - minutesAgo * 60_000).toISOString()
    await sql`insert or replace into job_applier_assistant_tasks
      (task_id,provider,run_id,kind,state,error_code,error_message,deadline_ms,created_ms,updated_ms)
      values (${runId},'fake',${runId},'text','failed','timeout',${message},1,1,1)`.execute(app.db)
    const error = JSON.stringify({ message })
    await sql`update workflow_runs set updated_at=${then} where status='failed'`.execute(app.db)
    await sql`update workflow_runs set error=${error} where workflow_run_id=${runId}`.execute(
      app.db,
    )
    return check()
  }
  assert.equal(await unanswered(50), 'failed')
  assert.equal(await unanswered(70, unreachable), 'working')
  assert.equal(await unanswered(70, unreachable), 'working')
  assert.equal(await unanswered(70), 'working')
  assert.equal(await unanswered(70), 'failed')

  // The same goes for the check of the résumé that follows a reading.
  const key = { jobId: '42', document: 'us' as const }
  const criteria = [{ text: 'Leads', quote: 'Lead two zeppelins.', group: 'core' as const }]
  const checked = await requestAssessment({ ...key, text: 'Led zeppelins.', criteria })
  const again = () => reviewLost(app.db, key)
  assert.equal(await again(), false)
  await sql`insert into job_applier_codex_runs (request_id,job_id,kind,document,state,reason,updated_at)
    values (${checked.review.revision},'42','review','us','blocked','timeout',1)`.execute(app.db)
  assert.equal(await again(), true)
  // Asking again marks the ones before as cancelled. They still count.
  await sql`insert into job_applier_codex_runs (request_id,job_id,kind,document,state,reason,updated_at)
    values ('a','42','review','us','blocked','cancelled',1),
      ('b','42','review','us','blocked','cancelled',1)`.execute(app.db)
  assert.equal(await again(), false)
})
