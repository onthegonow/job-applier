import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { QuestionHeaders } from '../../src/job-applier/forms.js'
import { previewMarker } from '../../src/lib/preview.js'
import { syntheticDatabase, syntheticFiles } from '../lib/fixtures/synthetic.js'

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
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

async function setup(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'job-applier-sync-'))
  syntheticFiles(root)
  writeFileSync(join(root, 'local/sheet.json'), '{"spreadsheet":"synthetic-sheet"}')
  const sheetFile = join(root, 'google.json')
  const file = join(root, 'data/pikku.db')
  const db = await syntheticDatabase(file, root)
  // Only this test's work may run.
  db.exec(
    'delete from workflow_step; delete from workflow_runs; delete from job_applier_codex_runs',
  )
  db.exec('pragma busy_timeout=5000')
  let child: ChildProcess | undefined
  const sheet = {
    get: () => JSON.parse(readFileSync(sheetFile, 'utf8')) as Record<string, string[][]>,
    set: (rows: unknown[][]) =>
      writeFileSync(
        sheetFile,
        JSON.stringify({ [tab]: [header.split(','), ...rows], [questions]: [QuestionHeaders] }),
      ),
    calls: (kind: string) =>
      existsSync(sheetFile + '.log')
        ? readFileSync(sheetFile + '.log', 'utf8')
            .split('\n')
            .filter((line) => line === kind).length
        : 0,
  }
  sheet.set([row('synthetic-requirement', 'Sheet')])
  const kill = async () => {
    child?.kill('SIGKILL')
    await pause(200)
  }
  t.after(async () => {
    await kill()
    db.close()
    rmSync(root, { recursive: true, force: true })
  })
  return {
    db,
    sheet,
    release: () => writeFileSync(sheetFile + '.go', ''),
    markCopy: () => writeFileSync(join(root, previewMarker), '{}'),
    kill,
    async start(env: Record<string, string> = {}) {
      let output = ''
      child = spawn(
        process.execPath,
        ['--no-env-file', join(import.meta.dirname, '../lib/fixtures/sheet-server.ts')],
        {
          cwd: root,
          stdio: ['ignore', 'pipe', 'pipe'],
          env: {
            HOME: root,
            PATH: process.env.PATH,
            TMPDIR: process.env.TMPDIR,
            JOB_APPLIER_ROOT: root,
            PIKKU_DATA_DIR: join(root, 'data'),
            PIKKU_DATABASE_FILE: file,
            BETTER_AUTH_SECRET: 'synthetic-secret-for-tests-only-00000000',
            JOB_APPLIER_GOOGLE_ACCESS_TOKEN: 'synthetic-token',
            TEST_SHEET_FILE: sheetFile,
            ...env,
          },
        },
      )
      child.stdout!.on('data', (chunk) => (output += chunk))
      child.stderr!.on('data', (chunk) => (output += chunk))
      for (let i = 0; i < 300 && !/READY \d+/.test(output) && child.exitCode === null; i++)
        await pause(100)
      const port = /READY (\d+)/.exec(output)?.[1]
      assert.ok(port, output)
      const origin = 'http://127.0.0.1:' + port
      return async (path: string, body: unknown = {}) => {
        const response = await fetch(
          origin + '/job-applier/sheet-sync' + (path === '/status' ? '' : path),
          {
            method: path === '/status' ? 'GET' : 'POST',
            headers: { Origin: origin, 'Content-Type': 'application/json' },
            body: path === '/status' ? undefined : JSON.stringify(body),
          },
        )
        return { status: response.status, body: await response.json(), output: () => output }
      }
    },
    runs: (workflow = 'syncApplicationCatalogs') =>
      db
        .prepare(
          'select workflow_run_id id, status, output from workflow_runs where workflow=? order by rowid',
        )
        .all(workflow) as { id: string; status: string; output: string }[],
    catalog: () =>
      db
        .prepare(
          `select cells_json cells, baseline_json baseline, conflict_json conflict
           from job_applier_catalog_rows order by record_id`,
        )
        .all() as { cells: string; baseline: string | null; conflict: string | null }[],
    // A dead process's claim on its step normally takes up to a minute to lapse.
    lapse() {
      db.exec('update workflow_step set lease_expires_at=1 where lease_expires_at is not null')
      db.exec('delete from pikku_lease')
    },
  }
}

async function until(check: () => boolean, message: () => string) {
  for (let i = 0; i < 900 && !check(); i++) await pause(100)
  assert.ok(check(), message())
}

void test('a sync killed after Google took the rows', { timeout: 200_000 }, async (t) => {
  const app = await setup(t)
  app.db.exec(`insert into job_applier_catalog_rows(tab,record_id,local_row,cells_json)
    values('${tab}','zz-new',3,'${JSON.stringify(row('zz-new', 'Added here'))}')`)
  const first = await app.start({ TEST_SHEET_MODE: 'silent' })
  void first('').catch(() => undefined)
  await until(
    () => app.sheet.calls('write') === 1,
    () => JSON.stringify(app.runs()),
  )
  await app.kill()
  // Meanwhile someone corrects one of the two rows that did arrive.
  const rows = app.sheet.get()[tab]!.slice(1)
  assert.deepEqual(
    rows.map((cells) => cells[1]),
    ['Local', 'Added here'],
  )
  app.sheet.set([rows[0]!, row('zz-new', 'Corrected in the Sheet')])
  app.lapse()

  const post = await app.start()
  await until(
    () => app.runs()[0]!.status === 'failed',
    () => JSON.stringify(app.runs()),
  )
  assert.equal(app.sheet.calls('write'), 1)
  // Pikku ends the run here without its catch. A new sync starts by itself and settles both rows.
  await until(
    () => app.runs().length === 2 && app.runs()[1]!.status === 'completed',
    () => JSON.stringify(app.runs()),
  )
  assert.equal(app.sheet.calls('write'), 1)
  assert.equal((await post('/status')).body.running, false)
  const [kept, edited] = app.catalog()
  assert.equal(kept!.baseline, kept!.cells)
  assert.match(edited!.conflict!, /Corrected in the Sheet/)
  assert.match(edited!.cells, /Added here/)
  assert.deepEqual(
    app.sheet
      .get()
      [tab]!.slice(1)
      .map((cells) => cells[1]),
    ['Local', 'Corrected in the Sheet'],
  )
  const steps = JSON.stringify(app.db.prepare('select * from workflow_step').all())
  assert.doesNotMatch(steps, /Added here|Corrected in the Sheet/)
})

void test(
  'a write that fails after Google took it is read back at once',
  { timeout: 60_000 },
  async (t) => {
    const app = await setup(t)
    const post = await app.start({ TEST_SHEET_MODE: 'broken' })
    await post('')
    await until(
      () => app.runs()[0]!.status === 'failed',
      () => JSON.stringify(app.runs()),
    )
    assert.equal(app.sheet.calls('write'), 1)
    const [kept] = app.catalog()
    assert.equal(kept!.baseline, kept!.cells)
    const answer = await post('/status')
    assert.match(answer.body.error, /^The sync stopped while writing/)
  },
)

void test(
  'two requests share one sync, and nothing waits for Google',
  { timeout: 60_000 },
  async (t) => {
    const app = await setup(t)
    const post = await app.start({ TEST_SHEET_MODE: 'silent' })
    const answers = await Promise.race([Promise.all([post(''), post('')]), pause(10_000)])
    assert.ok(answers, 'the request waited for Google')
    assert.deepEqual(
      (answers as { body: { running: boolean; queued: boolean } }[]).map(({ body }) => [
        body.running,
        body.queued,
      ]),
      [
        [true, true],
        [true, true],
      ],
    )
    assert.equal(app.runs().length, 1)
  },
)

void test(
  'an edit saved while a sync writes is sent by the same sync',
  { timeout: 60_000 },
  async (t) => {
    const app = await setup(t)
    const post = await app.start({ TEST_SHEET_MODE: 'held' })
    await post('')
    await until(
      () => app.sheet.calls('writing') === 1,
      () => JSON.stringify(app.runs()),
    )
    app.db
      .prepare(
        "update job_applier_catalog_rows set cells_json=? where record_id='synthetic-requirement'",
      )
      .run(JSON.stringify(row('synthetic-requirement', 'Later edit')))
    const joined = await post('')
    assert.equal(joined.body.running, true)
    app.release()
    await until(
      () => app.runs()[0]!.status === 'completed',
      () => JSON.stringify(app.runs()),
    )
    assert.equal(app.runs().length, 1)
    assert.equal(app.sheet.get()[tab]![1]![1], 'Later edit')
    const { body } = await post('/status')
    assert.deepEqual([body.dirty, body.queued, body.running], [0, false, false])
  },
)

void test('without a connection the edits stay pending', { timeout: 60_000 }, async (t) => {
  const app = await setup(t)
  let post = await app.start({ JOB_APPLIER_GOOGLE_ACCESS_TOKEN: '' })
  const { status, body } = await post('')
  assert.equal(status, 200, JSON.stringify(body))
  assert.deepEqual(
    [body.configured, body.queued, body.dirty, body.error],
    [false, true, 1, undefined],
  )
  assert.deepEqual(app.runs(), [])
  await app.kill()
  post = await app.start({ TEST_SHEET_MODE: 'refused' })
  await post('')
  await until(
    () => app.runs()[0]?.status === 'completed',
    () => JSON.stringify(app.runs()),
  )
  assert.match(app.runs()[0]!.output, /not-connected/)
})

void test(
  'a connector plan survives a restart and is used once',
  { timeout: 120_000 },
  async (t) => {
    const app = await setup(t)
    let post = await app.start()
    const before = { requirements: app.sheet.get()[tab], questions: [QuestionHeaders] }
    const plan = await post('/plan', before)
    assert.equal(plan.status, 200, JSON.stringify(plan.body))
    assert.equal(plan.body.updates.length, 1)
    const token = plan.body.token as string
    await app.kill()
    app.lapse()
    post = await app.start()
    assert.equal((await post('/confirm', { token, ...before })).status, 409)
    const after = {
      ...before,
      requirements: [header.split(','), row('synthetic-requirement', 'Local')],
    }
    const done = await post('/confirm', { token, ...after })
    assert.equal(done.status, 200, JSON.stringify(done.body))
    assert.deepEqual([done.body.dirty, done.body.queued], [0, false])
    await until(
      () => app.runs('connectorCatalogPlan')[0]!.status === 'completed',
      () => JSON.stringify(app.runs('connectorCatalogPlan')),
    )
    assert.equal((await post('/confirm', { token, ...after })).status, 409)
    assert.equal(app.sheet.calls('write'), 0)
  },
)

void test(
  'an unfinished sync copied into a preview stays stopped',
  { timeout: 60_000 },
  async (t) => {
    const app = await setup(t)
    const post = await app.start({ TEST_SHEET_MODE: 'silent' })
    void post('').catch(() => undefined)
    await until(
      () => app.sheet.calls('write') === 1,
      () => JSON.stringify(app.runs()),
    )
    await app.kill()
    app.lapse()
    const saved = { runs: app.runs(), catalog: app.catalog(), reads: app.sheet.calls('read') }
    app.markCopy()
    const copy = await app.start({ JOB_APPLIER_PREVIEW: '1' })
    for (const path of ['', '/plan'])
      assert.equal((await copy(path, { requirements: [], questions: [] })).status, 423)
    await pause(35_000)
    assert.deepEqual(
      { runs: app.runs(), catalog: app.catalog(), reads: app.sheet.calls('read') },
      saved,
    )
  },
)

void test(
  'an unanswered connector plan expires, also across a restart',
  { timeout: 90_000 },
  async (t) => {
    const app = await setup(t)
    let post = await app.start()
    const rows = { requirements: app.sheet.get()[tab], questions: [QuestionHeaders] }
    const { token } = (await post('/plan', rows)).body
    await until(
      () => app.runs('connectorCatalogPlan')[0]!.status === 'suspended',
      () => JSON.stringify(app.runs('connectorCatalogPlan')),
    )
    await app.kill()
    const { state } = app.db
      .prepare('select state from workflow_runs where workflow_run_id=?')
      .get(token) as { state: string }
    const past = state.replace(/"expiresAt":"[^"]+"/, '"expiresAt":"2026-01-01T00:00:00.000Z"')
    assert.notEqual(past, state)
    app.db.prepare('update workflow_runs set state=? where workflow_run_id=?').run(past, token)
    post = await app.start()
    const arrived = {
      ...rows,
      requirements: [header.split(','), row('synthetic-requirement', 'Local')],
    }
    const late = await post('/confirm', { token, ...arrived })
    assert.equal(late.status, 409, JSON.stringify(late.body))
    await until(
      () => app.runs('connectorCatalogPlan')[0]!.output?.includes('expired'),
      () => JSON.stringify(app.runs('connectorCatalogPlan')),
    )
    assert.equal((await post('/status')).body.dirty, 1)
  },
)
