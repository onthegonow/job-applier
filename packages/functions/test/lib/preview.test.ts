import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { assertWholeCopy, previewMarker, previewMode } from '../../src/lib/preview.js'
import { holdBackgroundWork } from '../../src/lib/preview-guard.js'

const refusal = 'This is a preview copy. Sending, form filling and syncing are turned off.'
const repo = fileURLToPath(new URL('../../../../', import.meta.url))

// A preview refuses to run beside a development database, and a used checkout has one.
const elsewhere = mkdtempSync(join(tmpdir(), 'job-applier-empty-'))
process.chdir(elsewhere)
process.on('exit', () => rmSync(elsewhere, { recursive: true, force: true }))

async function routes(preview: string) {
  const { stdout } = await promisify(execFile)(
    process.execPath,
    ['--no-env-file', join(import.meta.dirname, 'fixtures/outbound-routes.ts')],
    {
      timeout: 60_000,
      env: { HOME: process.env.HOME, PATH: process.env.PATH, JOB_APPLIER_PREVIEW: preview },
    },
  )
  return JSON.parse(stdout.split('RESULT')[1]!) as Record<
    string,
    { error: string; calls: string[] }
  >
}

void test(
  'every outbound route refuses in preview and nothing is called',
  { timeout: 90_000 },
  async () => {
    const results = await routes('1')
    assert.ok(Object.keys(results).length > 30)
    for (const [name, { error, calls }] of Object.entries(results)) {
      assert.deepEqual(calls, [], name + ' reached the outside')
      // Bun does not let its own fetch be replaced. It is pointed at a dead proxy instead.
      if (name === 'bunFetch') assert.match(error, /Unable to connect/)
      else assert.equal(error, refusal, name)
    }
  },
)

void test(
  'without the flag the same routes reach their recorders',
  // Bringing a browser tab forward only does something on macOS.
  { timeout: 90_000, skip: process.platform !== 'darwin' },
  async () => {
    const results = await routes('')
    const quiet = Object.entries(results).filter(([, { calls }]) => !calls.length)
    assert.deepEqual(quiet, [])
  },
)

void test('a copy stays a preview when it is opened without the flag', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'job-applier-marker-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  assert.equal(previewMode({}), false)
  assert.equal(previewMode({ JOB_APPLIER_PREVIEW: '1' }), true)
  assert.equal(previewMode({ JOB_APPLIER_PREVIEW: '0' }), false)
  assert.equal(previewMode({ JOB_APPLIER_ROOT: root }), false)
  writeFileSync(join(root, previewMarker), '{}')
  assert.equal(previewMode({ JOB_APPLIER_ROOT: root }), true)
  assert.equal(previewMode({ PIKKU_DATA_DIR: root, JOB_APPLIER_PREVIEW: '0' }), true)
  assert.equal(previewMode({ PIKKU_DATABASE_FILE: join(root, 'pikku.db') }), true)
})

void test('host services keep reading and refuse to start or resume work', async () => {
  const calls: string[] = []
  class Host {
    async startWorkflow() {
      calls.push('startWorkflow')
    }
    async somethingAddedLater() {
      calls.push('somethingAddedLater')
    }
    startRecovery() {
      calls.push('startRecovery')
    }
    async getRun() {
      return 'run'
    }
    async start() {
      calls.push('start')
    }
    async stop() {
      calls.push('stop')
    }
    async scheduleRPC() {
      calls.push('scheduleRPC')
    }
    async add() {
      calls.push('add')
    }
  }
  const workflowService = new Host()
  const schedulerService = new Host()
  const queueService = new Host()
  const triggerService = new Host()
  holdBackgroundWork({ workflowService, schedulerService, queueService, triggerService })
  await assert.rejects(workflowService.startWorkflow(), { message: refusal })
  await assert.rejects(workflowService.somethingAddedLater(), { message: refusal })
  await assert.rejects(schedulerService.scheduleRPC(), { message: refusal })
  await assert.rejects(queueService.add(), { message: refusal })
  workflowService.startRecovery()
  await schedulerService.start()
  await triggerService.start()
  assert.deepEqual(calls, [])
  assert.equal(await workflowService.getRun(), 'run')
  await schedulerService.stop()
  assert.deepEqual(calls, ['stop'])
})

void test('any one path into a copy turns preview on, through links too', (t) => {
  const base = mkdtempSync(join(tmpdir(), 'job-applier-marker-'))
  t.after(() => rmSync(base, { recursive: true, force: true }))
  const data = join(base, 'copy/data')
  mkdirSync(data, { recursive: true })
  writeFileSync(join(data, previewMarker), '{}')
  writeFileSync(join(data, 'pikku.db'), '')
  symlinkSync(join(data, 'pikku.db'), join(base, 'linked.db'))
  for (const file of [join(data, 'pikku.db'), join(base, 'linked.db')]) {
    assert.equal(previewMode({ JOB_APPLIER_RUNTIME_DB: file }), true, file)
    assert.equal(previewMode({ PIKKU_DATABASE_FILE: file }), true, file)
  }
  mkdirSync(join(base, 'plain'))
  symlinkSync(join(data, 'pikku.db'), join(base, 'plain/pikku.db'))
  assert.equal(previewMode({ PIKKU_DATA_DIR: join(base, 'plain') }), true)
})

void test('a preview needs its files and its database in one marked copy', (t) => {
  const base = mkdtempSync(join(tmpdir(), 'job-applier-mix-'))
  t.after(() => rmSync(base, { recursive: true, force: true }))
  const make = (name: string, marked: boolean) => {
    const root = join(base, name)
    mkdirSync(join(root, 'data'), { recursive: true })
    mkdirSync(join(root, 'local'))
    writeFileSync(join(root, 'data/pikku.db'), '')
    if (marked)
      for (const folder of [root, join(root, 'data')])
        writeFileSync(join(folder, previewMarker), '{}')
    return {
      JOB_APPLIER_ROOT: root,
      PIKKU_DATA_DIR: join(root, 'data'),
      PIKKU_DATABASE_FILE: join(root, 'data/pikku.db'),
      JOB_APPLIER_RUNTIME_DB: join(root, 'data/pikku.db'),
    }
  }
  const copy = make('copy', true)
  const other = make('other copy', true)
  const live = make('live', false)
  const { JOB_APPLIER_ROOT, PIKKU_DATA_DIR, JOB_APPLIER_RUNTIME_DB } = copy
  assert.doesNotThrow(() => assertWholeCopy(copy))
  assert.doesNotThrow(() => assertWholeCopy({ JOB_APPLIER_ROOT, PIKKU_DATA_DIR }))
  assert.doesNotThrow(() => assertWholeCopy({ JOB_APPLIER_ROOT, JOB_APPLIER_RUNTIME_DB }))
  symlinkSync(copy.JOB_APPLIER_ROOT, join(base, 'linked copy'))
  assert.doesNotThrow(() =>
    assertWholeCopy({ ...copy, JOB_APPLIER_ROOT: join(base, 'linked copy') }),
  )

  symlinkSync(live.PIKKU_DATABASE_FILE, join(copy.PIKKU_DATA_DIR, 'linked.db'))
  symlinkSync(join(live.JOB_APPLIER_ROOT, 'missing.db'), join(copy.PIKKU_DATA_DIR, 'dangling.db'))
  const half = make('half', true)
  rmSync(join(half.JOB_APPLIER_ROOT, 'local'), { recursive: true })
  symlinkSync(join(live.JOB_APPLIER_ROOT, 'local'), join(half.JOB_APPLIER_ROOT, 'local'))
  const mixes: Record<string, NodeJS.ProcessEnv> = {
    'the flag on live folders': live,
    'nothing set': {},
    'no database': { JOB_APPLIER_ROOT },
    'the runtime database alone': { JOB_APPLIER_RUNTIME_DB },
    'the data folder alone': { PIKKU_DATA_DIR },
    'live files with copied data': { ...copy, JOB_APPLIER_ROOT: live.JOB_APPLIER_ROOT },
    'copied files with live data': { ...live, JOB_APPLIER_ROOT },
    'a live data folder': { ...copy, PIKKU_DATA_DIR: live.PIKKU_DATA_DIR },
    'a live database file': { ...copy, PIKKU_DATABASE_FILE: live.PIKKU_DATABASE_FILE },
    'a live runtime database': { ...copy, JOB_APPLIER_RUNTIME_DB: live.JOB_APPLIER_RUNTIME_DB },
    'two copies': { ...copy, JOB_APPLIER_ROOT: other.JOB_APPLIER_ROOT },
    'a link to a live database': {
      ...copy,
      PIKKU_DATABASE_FILE: join(PIKKU_DATA_DIR, 'linked.db'),
    },
    'a link to a database not made yet': {
      ...copy,
      PIKKU_DATABASE_FILE: join(PIKKU_DATA_DIR, 'dangling.db'),
    },
    'private files linked to the live ones': half,
  }
  for (const [name, env] of Object.entries(mixes))
    assert.throws(() => assertWholeCopy(env), /one preview copy/, name)
})

void test(
  'the PDF renderer starts, and any other process is still refused',
  { timeout: 60_000 },
  async (t) => {
    const root = mkdtempSync(join(tmpdir(), 'job-applier-renderer-'))
    t.after(() => rmSync(root, { recursive: true, force: true }))
    writeFileSync(join(root, previewMarker), '{}')
    const fake =
      "let n = 0; for await (const part of process.stdin) n += part.length; process.stdout.write('%PDF fake ' + n)"
    const checkout = 'packages/functions/src/job-applier'
    for (const folder of ['data', 'pdf-renderer', checkout])
      mkdirSync(join(root, folder), { recursive: true })
    writeFileSync(join(root, 'pdf-renderer/worker.mjs'), fake)
    writeFileSync(join(root, checkout, 'pdf-renderer.ts'), fake)
    const { stdout } = await promisify(execFile)(
      process.execPath,
      ['--no-env-file', join(import.meta.dirname, 'fixtures/preview-renderer.ts')],
      {
        cwd: root,
        env: {
          HOME: root,
          PATH: process.env.PATH,
          JOB_APPLIER_PREVIEW: '1',
          JOB_APPLIER_ROOT: root,
          PIKKU_DATA_DIR: join(root, 'data'),
          JOB_APPLIER_RENDER_BUN: process.execPath,
        },
      },
    )
    const result = JSON.parse(stdout.split('RESULT')[1]!)
    assert.equal(result.packaged, '%PDF fake 2')
    assert.deepEqual(result.after, [refusal, refusal])
    assert.notEqual(result.failed, 'started')
    assert.deepEqual(result.afterFailure, [refusal, refusal])
    assert.equal(result.pdf, '%PDF fake 2')
    assert.equal(result.otherScript, refusal)
    if (process.platform === 'darwin') assert.match(result.macPdf, /execution error/)
    assert.deepEqual(result.afterMacPdf, [refusal, refusal])
    assert.deepEqual(result.otherOsascript, Array(4).fill(refusal))
  },
)

// The files allowed to hold a way out of the Mac. A new one must be blocked and listed here.
const known = {
  'packages/functions/src/lib/preview-guard.ts': 'the guard itself',
  'packages/functions/src/job-applier/storage.ts': 'assistant, browser focus, PDF',
  'packages/functions/src/job-applier/google-sheets.ts': 'Google Sheets',
  'packages/functions/src/job-applier/requirements.ts': 'requirements model',
  'packages/functions/src/job-applier/company-research.ts': 'company pages',
  'packages/functions/src/job-applier/bug-report.ts':
    'the update server, after the person pressed Send',
  'packages/functions/src/job-applier/pdf.ts': 'offline Chromium in the PDF worker',
  'packages/functions/src/job-applier/form-capture.js': 'run by an assistant in its own browser',
  'packages/functions/src/job-applier/browser-capture.js': 'run by an assistant in its own browser',
  'packages/functions/src/lib/data-lock.ts': 'locks the data folder, no process or network',
  'packages/functions/src/lib/awake.ts': 'reads a clock, no process or network',
  'packages/functions/src/lib/bun-ffi.d.ts': 'types only',
  'packages/functions/src/providers/terminal-setup.ts': 'setup command, this Mac only',
  'scripts/lead.ts': 'local event feed',
  'scripts/package-mac.mjs': 'build only',
  'scripts/hide-build-paths.mjs': 'build only',
  'scripts/package-standalone.mjs': 'build only',
  'scripts/test-packaged-pdf.mjs': 'test only',
  'scripts/mac-sqlite.mjs': 'build only',
  'scripts/sign-mac.mjs': 'build only',
  'scripts/package-dmg.mjs': 'build only',
  'scripts/check-mac-privacy.mjs': 'build only',
  'scripts/notarize-mac.mjs': 'release commands, run by hand',
  'scripts/release/bucket.ts': 'release commands, run by hand',
  'scripts/release/build.ts': 'release commands, run by hand',
  'scripts/release/checks.ts': 'release commands, and the Mac build: asks GitHub for its checks',
  'scripts/release/lock.ts': 'holds and waits for a lock file, no network',
  'scripts/release/finished.ts': 'release commands, run by hand',
  'scripts/release-publish.ts': 'release commands, run by hand',
  'scripts/release-mac.ts': 'release commands, run by hand',
  'scripts/release-promote.ts': 'release commands, run by hand',
  'scripts/update-e2e/build.ts': 'test only',
  'scripts/update-trial.ts': 'test only',
  'scripts/verify.ts': 'developer command, run by hand',
  'scripts/scenarios.ts': 'developer command, and CI: starts the scenarios’ server, this Mac only',
  'scripts/dev-data.ts': 'developer command, run by hand',
  'scripts/onboarding-sim.ts':
    'developer command, run by hand: starts dev-data.ts, calls this Mac only',
}
const outbound =
  /child_process|\bBun\.(?:spawn|spawnSync|\$|connect|udpSocket|listen|dns|fetch|FetchSession|SQL|sql|postgres|RedisClient|redis|S3Client|s3|WebView|openInEditor|cron)|from 'bun'|\bBun\[|(?<![-.\w])fetch\b|globalThis\.|node:(?:https?|http2|net|tls|dgram|dns|worker_threads|cluster)\b|\bWebSocket\b|\bEventSource\b|new Worker\b|\bbun:ffi\b|playwright|undici|axios|\bexeca\b|createRequire|process\.binding/

function sources(folder: string): string[] {
  return readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    const path = join(folder, entry.name)
    if (entry.isDirectory()) return sources(path)
    return /\.(?:ts|mjs|js)$/.test(entry.name) && !/\.(?:test|gen)\.ts$/.test(entry.name)
      ? [path]
      : []
  })
}

void test('no other source file opens a process or a connection', () => {
  const found = ['packages/functions/src', 'scripts']
    .flatMap((folder) => sources(join(repo, folder)))
    .filter((path) =>
      readFileSync(path, 'utf8')
        .split('\n')
        .some((line) => !line.trimStart().startsWith('//') && outbound.test(line)),
    )
    .map((path) => relative(repo, path))
  assert.deepEqual(
    found.filter((path) => !(path in known)),
    [],
  )
})
