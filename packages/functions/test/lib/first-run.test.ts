// A Mac with no Bun, Node, assistant, profile or résumé. All data is synthetic.
import assert from 'node:assert/strict'
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { after, test } from 'node:test'
import { codexTurn } from '../../src/job-applier/codex-client.js'
import type { z } from 'zod'
import { findResumes, readOnboarding } from '../../src/job-applier/onboarding.js'
import type { Onboarding, ResumeCandidates } from '../../src/job-applier/onboarding.schemas.js'
import { refreshOpportunities } from '../../src/job-applier/scout.js'
import { jobApplierPaths } from '../../src/job-applier/storage.js'
import { setupState } from '../../src/lib/setup-state.js'
import { chatGptApp, claudeApp } from '../../src/providers/adapters/apps.js'
import { setMachineForTests } from '../../src/providers/detect.js'
import { assistantServer } from '../providers/assistant-server.test.js'
import {
  applyMigrations,
  migrationsBefore,
  openDatabase,
  scratchFile,
  syntheticDatabase,
} from './fixtures/synthetic.js'

const home = mkdtempSync(join(tmpdir(), 'job applier first run '))
after(() => rmSync(home, { recursive: true, force: true }))

/** A Mac with only these apps. */
const installed = (...files: string[]) =>
  setMachineForTests({ env: {}, home, exists: (path) => files.includes(path) })
after(() => setMachineForTests(null))

const put = (path: string, text = '{}') => {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, text)
}

void test('an empty folder needs everything, and looking creates nothing', () => {
  const root = join(home, 'Empty Folder')
  mkdirSync(root)
  installed()
  assert.deepEqual(setupState(jobApplierPaths(root)), {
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
  installed(chatGptApp.paths[0])
  assert.deepEqual(setupState(paths), {
    folder: paths.local,
    resume: true,
    letterProfile: true,
    scoringProfile: true,
    assistant: true,
  })
})

void test('a first posting is saved before any setup, and its review uses the saved search', () => {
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
    market: 'Pennsylvania',
    age: 'Today',
    location: 'City',
    mode: 'Hybrid',
    reason: 'Matches enterprise work',
    check: 'Confirm availability',
  }
  const save = (locations: string[] | null, reviews = {}) =>
    refreshOpportunities(
      [posting],
      reviews,
      paths,
      undefined,
      undefined,
      locations && { roles: ['Chief of Staff'], locations, workplaces: [], queries: [] },
    )[0].score
  assert.throws(() => save(null, { 123456: review }), /Save the job search first/)
  assert.throws(() => save(['Ohio'], { 123456: review }), /market/)
  assert.equal(save(['Pennsylvania'], { 123456: review }), 76)
  // A later change of place leaves saved reviews readable.
  assert.equal(save(['Ohio']), 56)
})

type State = z.infer<typeof Onboarding>

void test('an assistant sets up a new person who is no product manager', async (t) => {
  const person = join(home, 'Person')
  const old = join(person, 'Documents/Work/Résumé 2024.pdf'.normalize('NFD'))
  const latest = join(person, 'Downloads/Sam_Example_CV.md')
  put(old, '%PDF-1.4 synthetic')
  put(latest, '# Sam Example\nChief of staff, synthetic')
  utimesSync(old, 1_700_000_000, 1_700_000_000)
  for (const other of ['Documents/cvs-receipt.pdf', 'Documents/resume.app/resume.pdf', 'cv.pdf'])
    put(join(person, other), '%PDF-')

  const { db, content, access, close } = await assistantServer()
  t.after(close)
  // One assistant on this Mac, so it is in use without a question.
  setMachineForTests({ env: {}, home: person, exists: (path) => path === claudeApp.paths[0] })
  const call = async (name: string, input: unknown = {}) => {
    const response = await fetch(access.url + '/assistant/tools/call', {
      method: 'POST',
      headers: { Origin: new URL(access.url).origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, input }),
    })
    return (await response.json()) as { result?: unknown; message?: string }
  }
  const tool = async <T = State>(name: string, input?: unknown) => {
    const { result, message } = await call(name, input)
    assert.ok(result, message ?? name)
    return result as T
  }

  // Greeting, with the assistant named and not asked for, then the résumé.
  let state = await tool('readOnboarding')
  assert.deepEqual([state.next, state.complete, state.assistant], ['resume', false, claudeApp.name])
  assert.match(
    state.guide!,
    /Greet the person[^]*do not ask again[^]*latest version you want to use/,
  )
  assert.match((await call('finishOnboarding')).message!, /main résumé first/)
  const { files, unreadable } = await tool<z.infer<typeof ResumeCandidates>>('findResumes')
  assert.deepEqual([files.map(({ path }) => path), unreadable], [[latest, old], []])

  // "No, not that one" and "yes, this one".
  for (const [input, refusal] of [
    [{}, /only one/],
    [{ path: latest, text: 'both' }, /only one/],
    [{ path: join(person, 'absent.pdf') }, /at this path/],
    [{ path: join(person, 'notes.pages') }, /Export/],
    [{ upload: { fileKey: 'interviews/x.pdf', name: 'x.pdf' } }, /Upload/],
  ] as const)
    assert.match((await call('saveMainResume', input)).message!, refusal)
  await tool('saveMainResume', { path: old })
  state = await tool('saveMainResume', { path: latest.replace(person, '~') })
  assert.deepEqual([state.next, state.resume?.name], ['search', 'Sam_Example_CV.md'])
  const stored = await content.listFilesByPrefix('files', 'resumes/')
  assert.equal(stored.length, 1, 'the replaced copy is gone')
  assert.deepEqual(
    await content.readFileAsBuffer({ bucket: 'files', key: stored[0] }),
    readFileSync(latest),
  )
  assert.equal(readFileSync(old, 'utf8'), '%PDF-1.4 synthetic')
  assert.match((await tool<{ url: string }>('readMainResume')).url, /^http:.*resumes/)

  // A new conversation carries on where this one stopped.
  assert.doesNotMatch(state.guide!, /Greet/)
  assert.match((await call('saveJobSearch', { roles: ['Chief of Staff'] })).message!, /location/)
  state = await tool('saveJobSearch', {
    roles: [' Chief of Staff ', 'Chief of Staff'],
    locations: ['Pennsylvania'],
    workplaces: ['hybrid', 'remote'],
  })
  assert.equal(state.next, 'finish')
  assert.match(state.guide!, /Chief of Staff\. Locations: Pennsylvania\. Workplace: hybrid, remote/)
  assert.deepEqual(state.search?.linkedin, [
    {
      keywords: '"Chief of Staff"',
      location: 'Pennsylvania',
      url: 'https://www.linkedin.com/jobs/search/?keywords=%22Chief+of+Staff%22&location=Pennsylvania&f_WT=3%2C2',
    },
  ])
  assert.deepEqual(state.search?.markets, ['Pennsylvania', 'Remote', 'Other'])

  // Their own words, kept as given.
  const own = [
    '"chief of staff" OR "head of operations"',
    'https://www.linkedin.com/jobs/search/?x=1',
  ]
  state = await tool('saveJobSearch', {
    roles: ['Chief of Staff'],
    locations: ['Pennsylvania', 'Delaware'],
    queries: own,
  })
  assert.deepEqual(state.search?.queries, own)
  assert.deepEqual(
    state.search?.linkedin.map(({ keywords, location }) => [keywords, location]),
    [
      [own[0], 'Pennsylvania'],
      [own[0], 'Delaware'],
      [own[1], null],
    ],
  )

  state = await tool('finishOnboarding')
  assert.deepEqual([state.complete, state.next, state.guide], [true, 'done', null])
  const { completedMs } = await db
    .selectFrom('jobApplierOnboarding')
    .select('completedMs')
    .executeTakeFirstOrThrow()
  assert.ok(completedMs)
})

void test('a folder macOS keeps closed is named, and an absent one is not', async (t) => {
  const closed = join(home, 'Closed')
  mkdirSync(closed, { mode: 0 })
  t.after(() => chmodSync(closed, 0o700))
  assert.deepEqual(await findResumes([closed, join(home, 'Absent')]), {
    files: [],
    unreadable: [closed],
  })
})

void test('a copy that already tracks jobs is never asked, and keeps its role words', async (t) => {
  const file = scratchFile('.db')
  ;(await syntheticDatabase(file, home, migrationsBefore('0043'))).close()
  await applyMigrations(file)
  const db = openDatabase(file)
  t.after(() => db.destroy())
  const state = await readOnboarding(db)
  assert.deepEqual([state.complete, state.guide], [true, null])
  assert.deepEqual(state.search?.roles, ['Product', 'Produit', 'Produkt'])
})

void test('either desktop app counts as an assistant', () => {
  const paths = jobApplierPaths(join(home, 'Either'))
  for (const app of [chatGptApp, claudeApp]) {
    installed(app.paths[0])
    assert.equal(setupState(paths).assistant, true)
  }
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
