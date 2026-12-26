import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { lead, syntheticDatabase, syntheticFiles } from './fixtures/synthetic.js'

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
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

async function start(preview: string) {
  const root = mkdtempSync(join(tmpdir(), 'job-applier-server-'))
  syntheticFiles(root)
  const file = join(root, 'data/pikku.db')
  const db = await syntheticDatabase(file, root)
  if (preview) writeFileSync(join(root, 'job-applier-preview.json'), '{}')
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
        JOB_APPLIER_PREVIEW: preview,
      },
    },
  )
  let output = ''
  child.stdout.on('data', (chunk) => (output += chunk))
  child.stderr.on('data', (chunk) => (output += chunk))
  for (let i = 0; i < 300 && !/READY \d+/.test(output) && child.exitCode === null; i++)
    await pause(100)
  const port = /READY (\d+)/.exec(output)?.[1]
  assert.ok(port, output)
  const origin = 'http://127.0.0.1:' + port
  return {
    root,
    file,
    before,
    rows,
    queue,
    output: () => output,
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
      child.kill('SIGKILL')
      db.close()
      await pause(100)
      rmSync(root, { recursive: true, force: true })
    },
  }
}

// Past the next whole minute, when every one-minute schedule has come due, and
// past Pikku's 30-second workflow recovery sweep.
const pastCronMinute = () => pause(Math.max(40_000, 60_000 - (Date.now() % 60_000) + 8_000))

void test(
  'saved work stays still past a cron minute, and local edits still save',
  { timeout: 120_000 },
  async (t) => {
    const app = await start('1')
    t.after(app.close)
    await pastCronMinute()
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
  },
)

// Proves the check above would notice: the same data starts work at once without the flag.
void test('the same data does start work without the flag', { timeout: 120_000 }, async (t) => {
  const app = await start('')
  t.after(app.close)
  await pastCronMinute()
  assert.match(app.output(), /Running scheduled task/)
  // Pikku's recovery picks up every copied unfinished run: a sleeping send, a
  // search and an assistant run. The preview above leaves all three untouched.
  assert.match(app.output(), /Workflow recovery: 1 sleeps woken/)
  type Step = { workflow_run_id: string }
  const steps = (rows: Record<string, unknown[]>, run: string) =>
    (rows.workflow_step as Step[]).filter((step) => step.workflow_run_id === run)
  for (const run of ['sleeping-send', 'interrupted-find', 'running-workflow'])
    assert.notDeepEqual(steps(app.rows(), run), steps(app.before.rows, run), run)
  assert.notDeepEqual(app.rows(), app.before.rows)
  assert.ok(app.calls().length > 0, app.output())
})

// The app must stop before anything opens the database.
void test('a mix of live and copied folders never starts', { timeout: 60_000 }, async (t) => {
  const make = async (marked: boolean) => {
    const root = mkdtempSync(join(tmpdir(), 'job-applier-mix-'))
    t.after(() => rmSync(root, { recursive: true, force: true }))
    const file = join(root, 'data/pikku.db')
    const db = await syntheticDatabase(file, root)
    db.exec('pragma wal_checkpoint(truncate); pragma journal_mode=delete')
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
  const mixes: Record<string, Record<string, string>> = {
    'live files, copied data': { JOB_APPLIER_ROOT: live.root, PIKKU_DATA_DIR: copy.data },
    'copied files, live data': { JOB_APPLIER_ROOT: copy.root, PIKKU_DATA_DIR: live.data },
    'copied runtime database alone': {
      JOB_APPLIER_RUNTIME_DB: copy.file,
      JOB_APPLIER_ROOT: live.root,
    },
  }
  for (const [name, env] of Object.entries(mixes)) {
    const before = state()
    const result = spawnSync(
      process.execPath,
      ['--no-env-file', join(import.meta.dirname, 'fixtures/preview-server.ts')],
      {
        cwd: live.root,
        encoding: 'utf8',
        timeout: 15_000,
        env: {
          HOME: live.root,
          PATH: process.env.PATH,
          PIKKU_DATABASE_FILE: env.PIKKU_DATA_DIR
            ? join(env.PIKKU_DATA_DIR, 'pikku.db')
            : copy.file,
          ...env,
        },
      },
    )
    assert.notEqual(result.status, 0, name)
    assert.match(result.stderr, /one preview copy/, name)
    assert.doesNotMatch(result.stdout, /READY/, name)
    assert.deepEqual(state(), before, name)
  }
})
