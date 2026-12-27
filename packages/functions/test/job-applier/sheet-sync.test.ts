import { test, type Mock, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { sql } from 'kysely'
import { QuestionHeaders } from '../../src/job-applier/forms.js'
import { localApp, until } from '../lib/fixtures/local-app.js'

const header = 'Requirement ID,Requirement,Category,Job IDs,Source quotes,Source URLs,Last seen'
const row = (id: string, text: string) => [
  id,
  text,
  'qualification',
  '42',
  '[]',
  '[]',
  '2026-01-01',
]
const tab = 'Job Requirements'
const questions = 'Application Submission Questions'

type Mode = 'normal' | 'silent' | 'broken' | 'held' | 'refused'
/** A Google Sheet in memory, so it outlives a crashed app. `mode` is how Google behaves. */
function googleSheet(rows: string[][]) {
  let sheet: Record<string, string[][]> = {}
  const calls: string[] = []
  const answer = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })
  let release = () => {}
  const released = new Promise<void>((resolve) => (release = resolve))
  const google = {
    mode: 'normal' as Mode,
    rows: () => sheet[tab].slice(1),
    set: (next: string[][]) =>
      (sheet = { [tab]: [header.split(','), ...next], [questions]: [QuestionHeaders] }),
    calls: (kind: string) => calls.filter((call) => call === kind).length,
    release,
  }
  google.set(rows)
  // localApp has replaced fetch. A second mock over it would outlive the test, in every later file.
  const { mock } = globalThis.fetch as unknown as Mock<typeof fetch>
  mock.mockImplementation((async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input)
    assert.equal(url.host, 'sheets.googleapis.com')
    const path = decodeURIComponent(url.pathname)
    if (google.mode === 'refused') return answer({}, 401)
    if (init?.method !== 'POST') {
      calls.push('read')
      return answer({ values: sheet[/'(.+)'!/.exec(path)![1]] })
    }
    calls.push('writing')
    if (google.mode === 'held') await released
    for (const { range, values } of JSON.parse(init.body as string).data) {
      const [, name, line] = /'(.+)'!A(\d+)/.exec(range)!
      sheet[name][Number(line) - 1] = values[0]
    }
    calls.push('write')
    // Google has the rows, but the app never hears back.
    if (google.mode === 'silent') await new Promise(() => {})
    return answer({}, google.mode === 'broken' ? 500 : 200)
  }) as typeof fetch)
  return google
}

async function setup(t: TestContext, env = { JOB_APPLIER_GOOGLE_ACCESS_TOKEN: 'synthetic-token' }) {
  const app = await localApp(t, { synthetic: true, env })
  const { root, db } = app
  writeFileSync(join(root, 'local/sheet.json'), '{"spreadsheet":"synthetic-sheet"}')
  const sheet = googleSheet([row('synthetic-requirement', 'Sheet')])
  const runs = (workflow = 'syncApplicationCatalogs') =>
    db
      .selectFrom('workflowRuns')
      .select(['workflowRunId', 'status', 'output'])
      .where('workflow', '=', workflow as never)
      .orderBy('createdAt')
      .execute()
  return {
    ...app,
    sheet,
    runs,
    ended: (status: string, workflow?: string) =>
      until('a run that is ' + status, async () => (await runs(workflow))[0]?.status === status),
    post: (path = '', body: unknown = {}) =>
      app.request('POST', '/job-applier/sheet-sync' + path, body),
    status: async () => (await app.request('GET', '/job-applier/sheet-sync')).body,
    catalog: async () =>
      (
        await sql<{ cells: string; baseline: string | null; conflict: string | null }>`
          select cells_json cells, baseline_json baseline, conflict_json conflict
          from job_applier_catalog_rows order by record_id`.execute(db)
      ).rows,
  }
}
const arrived = [header.split(','), row('synthetic-requirement', 'Local')]

void test('a sync killed after Google took the rows', async (t) => {
  const app = await setup(t)
  await sql`insert into job_applier_catalog_rows(tab,record_id,local_row,cells_json)
    values(${tab},'zz-new',3,${JSON.stringify(row('zz-new', 'Added here'))})`.execute(app.db)
  await app.start()
  app.sheet.mode = 'silent'
  await app.post()
  await until('the write', () => app.sheet.calls('write'))
  await app.kill()
  // Meanwhile someone corrects one of the two rows that did arrive.
  const rows = app.sheet.rows()
  assert.deepEqual(
    rows.map((cells) => cells[1]),
    ['Local', 'Added here'],
  )
  app.sheet.set([rows[0], row('zz-new', 'Corrected in the Sheet')])
  app.sheet.mode = 'normal'
  await app.start()
  await app.ended('failed')
  assert.equal(app.sheet.calls('write'), 1)
  // Pikku ends the run here without its catch. A new sync starts by itself and settles both rows.
  await app.schedule('resumeCatalogSync')
  await until('the next sync', async () => (await app.runs())[1]?.status === 'completed')
  assert.equal((await app.runs()).length, 2)
  assert.equal(app.sheet.calls('write'), 1)
  assert.equal((await app.status()).running, false)
  const [kept, edited] = await app.catalog()
  assert.equal(kept.baseline, kept.cells)
  assert.match(edited.conflict!, /Corrected in the Sheet/)
  assert.match(edited.cells, /Added here/)
  assert.deepEqual(
    app.sheet.rows().map((cells) => cells[1]),
    ['Local', 'Corrected in the Sheet'],
  )
  const steps = JSON.stringify(await app.db.selectFrom('workflowStep').selectAll().execute())
  assert.doesNotMatch(steps, /Added here|Corrected in the Sheet/)
})

void test('a write that fails after Google took it is read back at once', async (t) => {
  const app = await setup(t)
  await app.start()
  app.sheet.mode = 'broken'
  await app.post()
  await app.ended('failed')
  assert.equal(app.sheet.calls('write'), 1)
  const [kept] = await app.catalog()
  assert.equal(kept.baseline, kept.cells)
  assert.match((await app.status()).error, /^The sync stopped while writing/)
})

void test('requests share one sync without waiting for Google, and it sends a later edit too', async (t) => {
  const app = await setup(t)
  await app.start()
  app.sheet.mode = 'held'
  for (const { body } of await Promise.all([app.post(), app.post()]))
    assert.deepEqual([body.running, body.queued], [true, true])
  await until('the write', () => app.sheet.calls('writing'))
  await sql`update job_applier_catalog_rows
    set cells_json=${JSON.stringify(row('synthetic-requirement', 'Later edit'))}
    where record_id='synthetic-requirement'`.execute(app.db)
  assert.equal((await app.post()).body.running, true)
  app.sheet.release()
  await app.ended('completed')
  assert.equal((await app.runs()).length, 1)
  assert.equal(app.sheet.rows()[0][1], 'Later edit')
  const { dirty, queued, running } = await app.status()
  assert.deepEqual([dirty, queued, running], [0, false, false])
})

void test('without a connection the edits stay pending', async (t) => {
  const app = await setup(t, { JOB_APPLIER_GOOGLE_ACCESS_TOKEN: '' })
  await app.start()
  const { status, body } = await app.post()
  assert.equal(status, 200, JSON.stringify(body))
  assert.deepEqual(
    [body.configured, body.queued, body.dirty, body.error],
    [false, true, 1, undefined],
  )
  assert.deepEqual(await app.runs(), [])
  process.env.JOB_APPLIER_GOOGLE_ACCESS_TOKEN = 'synthetic-token'
  app.sheet.mode = 'refused'
  await app.start()
  await app.post()
  await app.ended('completed')
  assert.match(JSON.stringify((await app.runs())[0].output), /not-connected/)
})

void test('a connector plan survives a restart and is used once', async (t) => {
  const app = await setup(t)
  await app.start()
  const before = {
    requirements: [header.split(','), ...app.sheet.rows()],
    questions: [QuestionHeaders],
  }
  const plan = await app.post('/plan', before)
  assert.equal(plan.status, 200, JSON.stringify(plan.body))
  assert.equal(plan.body.updates.length, 1)
  const token = plan.body.token as string
  await app.kill()
  await app.start()
  assert.equal((await app.post('/confirm', { token, ...before })).status, 409)
  const after = { ...before, requirements: arrived }
  const done = await app.post('/confirm', { token, ...after })
  assert.equal(done.status, 200, JSON.stringify(done.body))
  assert.deepEqual([done.body.dirty, done.body.queued], [0, false])
  await app.ended('completed', 'connectorCatalogPlan')
  assert.equal((await app.post('/confirm', { token, ...after })).status, 409)
  assert.equal(app.sheet.calls('write'), 0)
})

void test('an unanswered connector plan expires, also across a restart', async (t) => {
  const app = await setup(t)
  await app.start()
  const rows = {
    requirements: [header.split(','), ...app.sheet.rows()],
    questions: [QuestionHeaders],
  }
  const { token } = (await app.post('/plan', rows)).body
  await app.ended('suspended', 'connectorCatalogPlan')
  await app.kill()
  const { rows: saved } = await sql<{ state: string }>`
    select state from workflow_runs where workflow_run_id=${token}`.execute(app.db)
  const state = typeof saved[0].state === 'string' ? saved[0].state : JSON.stringify(saved[0].state)
  const past = state.replace(/"expiresAt":"[^"]+"/, '"expiresAt":"2026-01-01T00:00:00.000Z"')
  assert.notEqual(past, state)
  await sql`update workflow_runs set state=${past} where workflow_run_id=${token}`.execute(app.db)
  await app.start()
  const late = await app.post('/confirm', { token, ...rows, requirements: arrived })
  assert.equal(late.status, 409, JSON.stringify(late.body))
  await until('the expiry', async () =>
    JSON.stringify((await app.runs('connectorCatalogPlan'))[0].output)?.includes('expired'),
  )
  assert.equal((await app.status()).dirty, 1)
})
