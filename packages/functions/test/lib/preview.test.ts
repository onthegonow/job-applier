import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { previewMarker, previewMode, previewRefusal } from '../../src/lib/preview.js'
import { holdBackgroundWork } from '../../src/lib/preview-guard.js'

const refusal = 'This is a preview copy. Sending, form filling and syncing are turned off.'
const repo = fileURLToPath(new URL('../../../../', import.meta.url))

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

void test('the flag uses the exact refusal', () => assert.equal(previewRefusal, refusal))

void test(
  'every outbound route refuses in preview and nothing is called',
  { timeout: 90_000 },
  async () => {
    const results = await routes('1')
    assert.ok(Object.keys(results).length > 30)
    for (const [name, { error, calls }] of Object.entries(results)) {
      assert.deepEqual(calls, [], name + ' reached the outside')
      assert.equal(error, refusal, name)
    }
  },
)

void test(
  'without the flag the same routes reach their recorders',
  { timeout: 90_000 },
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

// The files allowed to hold a way out of the Mac. A new one must be blocked and listed here.
const known = {
  'packages/functions/src/lib/preview-guard.ts': 'the guard itself',
  'packages/functions/src/job-applier/storage.ts': 'assistant, release check, browser focus, PDF',
  'packages/functions/src/job-applier/google-sheets.ts': 'Google Sheets',
  'packages/functions/src/job-applier/requirements.ts': 'requirements model',
  'packages/functions/src/job-applier/company-research.ts': 'company pages',
  'packages/functions/src/job-applier/pdf.ts': 'offline Chromium in the PDF worker',
  'packages/functions/src/job-applier/form-capture.js': 'run by an assistant in its own browser',
  'packages/functions/src/job-applier/browser-capture.js': 'run by an assistant in its own browser',
  'scripts/lead.ts': 'local event feed',
  'scripts/package-standalone.mjs': 'build only',
  'scripts/test-packaged-pdf.mjs': 'test only',
}
const outbound =
  /child_process|\bBun\.(?:spawn|spawnSync|\$|connect|udpSocket|listen|dns)|from 'bun'|(?<![-.\w])fetch\b|globalThis\.|node:(?:https?|http2|net|tls|dgram|dns|worker_threads|cluster)\b|\bWebSocket\b|\bEventSource\b|new Worker\b|\bbun:ffi\b|playwright|undici|axios|\bexeca\b|createRequire|process\.binding/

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
