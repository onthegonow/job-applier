// A Mac with no Bun, Node, assistant, profile or résumé. All data is synthetic.
import assert from 'node:assert/strict'
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import { after, test } from 'node:test'
import { codexTurn } from '../../src/job-applier/codex-client.js'
import { refreshOpportunities } from '../../src/job-applier/scout.js'
import { jobApplierPaths } from '../../src/job-applier/storage.js'
import { setupState } from '../../src/lib/setup-state.js'
import { assistantProgram } from '../../src/providers/adapters/program.js'

const home = mkdtempSync(join(tmpdir(), 'job applier first run '))
after(() => rmSync(home, { recursive: true, force: true }))

const put = (path: string, text = '{}') => {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, text)
}

void test('an empty folder needs everything, and looking creates nothing', () => {
  const root = join(home, 'Empty Folder')
  mkdirSync(root)
  const none = () => assistantProgram({}, () => false)
  assert.deepEqual(setupState(jobApplierPaths(root), none), {
    folder: join(root, 'local'),
    resume: false,
    letterProfile: false,
    scoringProfile: false,
    assistant: false,
  })
  assert.deepEqual(readdirSync(root), [])
})

void test('each file that is added is noticed', () => {
  const root = join(home, 'Added')
  const paths = jobApplierPaths(root)
  put(join(paths.local, 'cv-editor/us-main/template.html'), '<main></main>')
  put(join(paths.local, 'cv-editor/us-main/start.json'))
  put(join(paths.local, 'letter-profile.json'))
  put(join(paths.local, 'profile.json'))
  const some = () => assistantProgram({}, () => true)
  assert.deepEqual(setupState(paths, some), {
    folder: paths.local,
    resume: true,
    letterProfile: true,
    scoringProfile: true,
    assistant: true,
  })
})

void test('a first posting is saved without a scoring profile, and a review asks for one', () => {
  const paths = jobApplierPaths(join(home, 'First Posting'))
  const text = 'Work on software. '.repeat(25)
  const posting = {
    title: 'Product Lead',
    header: 'Example\nProduct Lead\nCity · 2 days ago\nApply',
    url: 'https://www.linkedin.com/jobs/view/123456/',
    body: 'About the job\n' + text,
    html: '<h2>About the job</h2><p>' + text + '</p>',
  }
  const [job] = refreshOpportunities([posting], {}, paths)
  assert.equal(job.score, null)
  const review = {
    fit: 4,
    tags: ['Robotics'],
    market: 'Local',
    age: 'Today',
    location: 'City',
    mode: 'Hybrid',
    reason: 'Matches enterprise work',
    check: 'Confirm availability',
  }
  assert.throws(() => refreshOpportunities([posting], { 123456: review }, paths), /profile\.json/)
})

void test('the assistant is found by its full path when PATH is empty', () => {
  const only = (wanted: string) => (path: string) => path === wanted
  for (const place of ['/opt/homebrew/bin/codex', '/usr/local/bin/codex', '/h/.local/bin/codex']) {
    const found = assistantProgram({ HOME: '/h', PATH: '' }, only(place))
    assert.equal(found.binary, place)
    assert.equal(found.found, true)
    // Its interpreter is usually installed beside it.
    assert.equal(found.path, dirname(place))
  }
  const inHome =
    '/h/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex'
  assert.equal(assistantProgram({ HOME: '/h' }, only(inHome)).binary, inHome)
  const path = ['/usr/bin', '/bin'].join(delimiter)
  assert.equal(assistantProgram({ HOME: '/h', PATH: path }, () => true).path, path)
})

void test('a chosen program is used alone, and a missing one is reported', () => {
  const env = { JOB_APPLIER_CODEX_BIN: '/chosen/codex', PATH: '/usr/bin' }
  assert.equal(assistantProgram(env, () => true).binary, '/chosen/codex')
  const gone = assistantProgram(env, () => false)
  assert.deepEqual([gone.binary, gone.found], ['/chosen/codex', false])
  assert.equal(assistantProgram({}, () => false).found, false)
})

void test('work for a missing assistant says it is missing, not interrupted', async (t) => {
  const before = process.env.JOB_APPLIER_CODEX_BIN
  t.after(() => {
    if (before === undefined) delete process.env.JOB_APPLIER_CODEX_BIN
    else process.env.JOB_APPLIER_CODEX_BIN = before
  })
  const turn = (binary: string) => {
    process.env.JOB_APPLIER_CODEX_BIN = binary
    return codexTurn({
      root: home,
      name: 'Synthetic',
      prompt: 'Synthetic',
      requestId: '00000000-0000-4000-8000-000000000000',
      signal: new AbortController().signal,
      ready: async () => {},
    })
  }
  await assert.rejects(turn(join(home, 'not-there')), { message: 'missing' })
  const stops = join(home, 'stops')
  put(stops, '#!/bin/sh\nexit 0\n')
  chmodSync(stops, 0o700)
  await assert.rejects(turn(stops), { message: 'interrupted' })
})
