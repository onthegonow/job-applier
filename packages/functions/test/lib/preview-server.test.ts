import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { until } from './fixtures/until.js'
import { lead, syntheticDatabase, syntheticFiles } from './fixtures/synthetic.js'

const config = join(import.meta.dirname, '../../src/config.ts')
const refusal = 'This is a preview copy. Sending, form filling and syncing are turned off.'
const work = [
  'job_applier_codex_runs',
  'job_applier_companies',
  'job_applier_catalog_rows',
  'job_applier_catalog_sync',
  'job_applier_inbox',
  'job_applier_events',
  'workflow_runs',
  'workflow_step',
  'workflow_step_history',
]
// Every unfinished run in the made-up data: a sleeping send, a search, an assistant run and a sync.
const unfinished = ['sleeping-send', 'interrupted-find', 'running-workflow', 'interrupted-sync']

// The app's schedules, each one wired in packages/functions/src/wirings.
const schedules = [
  'checkListingsToday',
  'goOnWithLostRuns',
  'monitorOutreach',
  'pollInbox',
  'pollOutcomes',
  'recoverClinicSearch',
  'recoverCompanyResearch',
  'recoverJobSearch',
  'recoverPeerStudies',
  'recoverRequirements',
  'renewSearchIdeas',
  'resendBugReports',
  'resumeCatalogSync',
  'startSavedRequests',
  'wakeWaitingThread',
]

async function startPreview() {
  const root = mkdtempSync(join(tmpdir(), 'job-applier-server-'))
  syntheticFiles(root)
  const file = join(root, 'data/pikku.db')
  const db = await syntheticDatabase(file, root)
  db.exec(`insert into workflow_runs(workflow_run_id,workflow,status,input,wire)
    values('interrupted-sync','syncApplicationCatalogs','running','{}','{}');
    -- The copy was made long after the message's 15-second pause.
    update workflow_step set created_at='2026-01-01T00:00:00.000Z',updated_at='2026-01-01T00:00:00.000Z';
    update workflow_runs set created_at='2026-01-01T00:00:00.000Z',updated_at='2026-01-01T00:00:00.000Z'`)
  writeFileSync(join(root, 'job-applier-preview.json'), '{}')
  const rows = () =>
    Object.fromEntries(
      work.map((table) => [table, db.prepare(`select * from ${table} order by 1`).all()]),
    )
  const queue = () => readFileSync(join(root, 'local/outreach/queue.json'), 'utf8')
  const before = { rows: rows(), queue: queue() }
  const child = spawn(
    process.execPath,
    ['--no-env-file', join(import.meta.dirname, 'fixtures/preview-server.ts')],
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
        JOB_APPLIER_PREVIEW: '1',
      },
    },
  )
  let output = ''
  child.stdout.on('data', (chunk) => (output += chunk))
  child.stderr.on('data', (chunk) => (output += chunk))
  const ready = () =>
    until('the server', () => /READY \d+/.test(output) || child.exitCode !== null, 20_000)
  await ready()
  const port = /READY (\d+)/.exec(output)?.[1]
  assert.ok(port, output)
  const origin = 'http://127.0.0.1:' + port
  return {
    root,
    file,
    before,
    rows,
    queue,
    /** Starts the same data as the app itself, without the flag and the marker. */
    async goLive() {
      output = ''
      child.kill('SIGUSR2')
      await ready()
    },
    output: () => output,
    schedules: () => JSON.parse(/ARMED (.*)/.exec(output)![1]) as string[],
    /** The unfinished runs that something has worked on. */
    resumed: () => {
      const now = rows()
      const of = (all: typeof now, run: string) =>
        ['workflow_runs', 'workflow_step'].map((table) =>
          (all[table] as { workflow_run_id: string }[]).filter((r) => r.workflow_run_id === run),
        )
      return unfinished.filter((run) => !isDeepStrictEqual(of(now, run), of(before.rows, run)))
    },
    calls: () => [...output.matchAll(/OUTBOUND (\S+)/g)].map((m) => m[1]),
    async post(path: string, body: unknown) {
      const response = await fetch(origin + path, {
        method: 'POST',
        headers: { Origin: origin, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
      return { status: response.status, body: await response.json() }
    },
    close: async () => {
      const gone = once(child, 'exit')
      if (child.kill('SIGKILL')) await gone
      db.close()
      rmSync(root, { recursive: true, force: true })
    },
  }
}

void test(
  'saved work that a normal start resumes stays still in a preview, where local edits still save',
  { timeout: 60_000 },
  async (t) => {
    const app = await startPreview()
    t.after(app.close)
    assert.deepEqual(app.schedules(), [])
    assert.deepEqual(app.calls(), [])
    assert.doesNotMatch(app.output(), /Running scheduled task|Workflow recovery/)
    assert.deepEqual(app.rows(), app.before.rows)
    assert.equal(app.queue(), app.before.queue)

    assert.deepEqual((await app.post('/editor/preview', {})).body, { preview: true, refusal })

    // Reading and local edits.
    const tracker = await app.post('/editor/tracker', {})
    assert.equal(tracker.status, 200, JSON.stringify(tracker.body))
    const job = tracker.body.jobs.find((j: { id: string }) => j.id === '43')
    const edited = await app.post('/editor/tracker/change', {
      jobId: '43',
      version: job.version,
      patch: { notes: 'Synthetic note', selected: true },
    })
    assert.equal(edited.status, 200, JSON.stringify(edited.body))
    assert.equal(edited.body.notes, 'Synthetic note')
    const letterEdit = await app.post('/editor/outreach', {
      jobId: '42',
      action: 'edit',
      id: lead.id,
      revision: lead.revision,
      text: 'Edited locally',
    })
    assert.equal(letterEdit.status, 200, JSON.stringify(letterEdit.body))
    // The copied run was cancelled by nobody and no new run was queued.
    assert.deepEqual(app.rows().job_applier_codex_runs, app.before.rows.job_applier_codex_runs)

    // Every action that would leave the Mac shows the refusal and changes nothing.
    const state = { rows: app.rows(), queue: app.queue() }
    const token = '00000000-0000-4000-8000-000000000002'
    const hash = 'a'.repeat(64)
    const criterion = { text: 'Synthetic', quote: 'Synthetic', group: 'core' }
    const refused: [string, unknown][] = [
      ['/editor/outreach', { jobId: '42', action: 'find' }],
      [
        '/editor/outreach',
        { jobId: '42', action: 'approve', id: lead.id, revision: token, text: 'Edited locally' },
      ],
      ['/editor/focus-application', { jobId: '42' }],
      ['/editor/browser-request', { jobId: '42', token }],
      ['/editor/tracker/change', { jobId: '42', version: 0, request: 'lead' }],
      ['/editor/events', { session: 'lead-session' }],
      ['/job-applier/sheet-sync', {}],
      ['/job-applier/sheet-sync/confirm', { token, requirements: [], questions: [] }],
      ['/job-applier/sheet-sync/plan', { requirements: [], questions: [] }],
      [
        '/editor/assessment/request',
        { jobId: '42', document: 'us', version: hash, text: 'Synthetic', criteria: [criterion] },
      ],
      ['/job-applier/runs/discovery', { batchId: hash.slice(0, 32) }],
      ['/job-applier/runs/application', { jobId: '42' }],
    ]
    for (const [path, body] of refused) {
      const result = await app.post(path, body)
      assert.equal(result.body.message, refusal, path + ' ' + JSON.stringify(result))
      assert.equal(result.status, 423, path)
    }
    assert.deepEqual(app.rows(), state.rows)
    assert.equal(app.queue(), state.queue)
    assert.deepEqual(app.calls(), [])
    assert.deepEqual(app.resumed(), [])
    assert.doesNotMatch(app.output(), /Running scheduled task|Workflow recovery/)

    // All of that would have moved without the flag: the same data, started as the app itself.
    await app.goLive()
    await until('the unfinished work to go on', () => app.resumed().length === 4, 20_000)
    await until('a way out', () => app.calls().length, 20_000)
    assert.match(app.output(), /Workflow recovery: 1 sleeps woken/)
    assert.deepEqual(app.schedules(), schedules)
  },
)

// The app must stop before anything opens the database.
void test('a mix of live and copied folders never starts', { timeout: 60_000 }, async (t) => {
  const make = async (marked: boolean) => {
    const root = mkdtempSync(join(tmpdir(), 'job-applier-mix-'))
    t.after(() => rmSync(root, { recursive: true, force: true }))
    const file = join(root, 'data/pikku.db')
    const db = await syntheticDatabase(file, root)
    db.close()
    if (marked)
      for (const folder of [root, join(root, 'data')])
        writeFileSync(join(folder, 'job-applier-preview.json'), '{}')
    return { root, file, data: join(root, 'data') }
  }
  const live = await make(false)
  const copy = await make(true)
  // Each file beside the databases, with its bytes and its last change.
  const state = () =>
    [live, copy].flatMap(({ data }) =>
      readdirSync(data).map((name) => {
        const path = join(data, name)
        return [path, readFileSync(path).toString('base64'), statSync(path).mtimeMs]
      }),
    )
  // preview.test.ts has every mix. This one shows that the config alone stops the process. Every
  // server imports it, so that happens before any of its code can open a database.
  const before = state()
  const result = spawnSync(
    process.execPath,
    ['--no-env-file', '-e', `await import(${JSON.stringify(config)}); console.log('READY')`],
    {
      cwd: live.root,
      encoding: 'utf8',
      timeout: 15_000,
      env: {
        HOME: live.root,
        PATH: process.env.PATH,
        JOB_APPLIER_ROOT: copy.root,
        PIKKU_DATA_DIR: live.data,
        PIKKU_DATABASE_FILE: live.file,
      },
    },
  )
  assert.notEqual(result.status, 0)
  assert.match(result.stderr, /one preview copy/)
  assert.doesNotMatch(result.stdout, /READY/)
  assert.deepEqual(state(), before)
})
