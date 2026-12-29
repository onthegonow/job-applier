import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  applyMigrations,
  migrations,
  migrationsBefore,
  freshDatabase,
} from '../packages/functions/test/lib/fixtures/synthetic.js'
import { readOnboarding } from '../packages/functions/src/job-applier/onboarding.js'
import { jobApplierPaths } from '../packages/functions/src/job-applier/storage.js'
import { setMachineForTests } from '../packages/functions/src/providers/detect.js'
import {
  blocked,
  combine,
  endOnboarding,
  freePort,
  needsRestart,
  reloadsPages,
  startOnboarding,
  waitsForPerson,
  written,
} from './dev-data.js'

const script = join(import.meta.dirname, 'dev-data.ts')
const lock = join(import.meta.dirname, '../packages/functions/src/lib/data-lock.ts')

void test('ports are free ones, and never those of the older tracker', async (t) => {
  const other = createServer().listen(0, '127.0.0.1')
  t.after(() => other.close())
  await once(other, 'listening')
  const { port: taken } = other.address() as { port: number }
  const free = await freePort()
  assert.equal(await freePort(free), free)
  for (const refused of [taken, 3000, 7104]) assert.notEqual(await freePort(refused), refused)
  assert.notEqual(await freePort(free, [free]), free)
})

void test('only files a person writes restart the server', () => {
  for (const file of ['lib/preview.ts', 'sqlite/0047-new.sql', 'reset-password.tsx'])
    assert.equal(written(file), true, file)
  for (const file of ['paraglide', 'paraglide/messages.js', 'scaffold/rpc.gen.ts', 'lib/.a.ts.swp'])
    assert.equal(written(file), false, file)
})

void test('a deploy restarts only for what cannot reload, and leaves work in a checkout alone', () => {
  const json = (more: object) =>
    JSON.stringify({ version: '1.0.0', scripts: { a: 'b' }, dependencies: { a: '1' }, ...more })
  const restarts = (file: string, after = '') =>
    needsRestart(['README.md', file], () => [json({}), after || json({})])
  for (const file of [
    'apps/app/src/pages/Tracker.tsx',
    'apps/app/messages/en.json',
    'apps/app/vite.config.ts',
    'packages/theme/themes/a.css',
    'scripts/dev-data.ts',
    'scripts/preview-data.ts',
    'packages/functions/src/lib/preview.test.ts',
  ])
    assert.equal(restarts(file), null, file)
  for (const file of [
    'db/sqlite/0053-new.sql',
    'packages/functions/src/lib/a.ts',
    'pikku.config.json',
  ])
    assert.equal(restarts(file), 'api', file)
  for (const file of ['bun.lock', 'patches/a.patch']) assert.equal(restarts(file), 'all', file)
  const manifest = 'package.json'
  assert.equal(restarts(manifest, json({ scripts: { a: 'c' }, description: 'New' })), null)
  assert.equal(restarts(manifest, json({ version: '1.0.1' })), 'api')
  assert.equal(restarts(manifest, json({ dependencies: { a: '2' } })), 'all')
  assert.equal(restarts('apps/app/package.json', json({ overrides: { a: '2' } })), 'all')
  const clean = { branch: '', changes: '', ahead: 0 }
  assert.equal(blocked(clean), null)
  assert.match(blocked({ ...clean, branch: 'main' })!, /on the branch main/)
  assert.match(blocked({ ...clean, changes: ' M a.ts' })!, /local changes:\n M a.ts/)
  assert.match(blocked({ ...clean, ahead: 2 })!, /2 commits that are not on main/)
})

void test('what loads open pages again, and what main does not bring in by itself', () => {
  const functions = 'packages/functions/src/mail/scan.ts'
  assert.equal(reloadsPages(['apps/app/src/pages/Forms.tsx', functions]), true)
  assert.equal(reloadsPages(['apps/app/src/pages/Forms.tsx', 'db/sqlite/0070-a.sql']), false)
  assert.equal(waitsForPerson([functions], 'api'), null)
  assert.match(waitsForPerson(['db/sqlite/0070-a.sql'], 'api')!, /the migration 0070-a\.sql/)
  assert.match(waitsForPerson(['bun.lock'], 'all')!, /new dependencies/)
})

void test('unmerged branches stay loaded together, and go once main has them', (t) => {
  const repo = mkdtempSync(join(tmpdir(), 'dev-deploy-'))
  t.after(() => rmSync(repo, { recursive: true, force: true }))
  const git = (...args: string[]) => {
    const by = ['-c', 'user.name=Test', '-c', 'user.email=test@example.test']
    const done = spawnSync('git', [...by, ...args], { cwd: repo, encoding: 'utf8' })
    assert.equal(done.status, 0, done.stderr)
    return done.stdout.trim()
  }
  const commit = (on: string, branch: string, file: string, text: string) => {
    git('checkout', '-q', '-B', branch, on)
    writeFileSync(join(repo, file), text)
    git('add', '.')
    git('commit', '-qm', branch + file)
    return { branch, commit: git('rev-parse', 'HEAD') }
  }
  git('init', '-q')
  git('commit', '-q', '--allow-empty', '-m', 'Start')
  const { commit: main } = commit('HEAD', 'main', 'a.txt', 'one')
  const a = commit(main, 'feat/a', 'a.txt', 'two')
  const b = commit(main, 'feat/b', 'b.txt', 'b')
  const first = combine(repo, main, main, a)
  const both = combine(repo, main, first.to, b)
  assert.deepEqual(both.branches, ['feat/a', 'feat/b'])
  assert.equal(git('show', both.to + ':a.txt') + git('show', both.to + ':b.txt'), 'twob')
  // Asked again without a branch, as a pull of main is.
  assert.equal(combine(repo, main, both.to).to, both.to)
  const c = commit(main, 'feat/c', 'a.txt', 'three')
  assert.throws(() => combine(repo, main, both.to, c), /feat\/c conflicts with feat\/a in a\.txt/)
  assert.deepEqual(combine(repo, main, both.to, c, 'feat/a').branches, ['feat/b', 'feat/c'])
  // A newer commit of the same branch takes the place of the older one.
  const newer = commit(main, 'feat/a', 'a.txt', 'four')
  assert.equal(git('show', combine(repo, main, both.to, newer).to + ':a.txt'), 'four')
  // Merged by a rebase, so under another ID, and then main went on.
  commit(main, 'main', 'other.txt', 'x')
  git('cherry-pick', a.commit)
  const { commit: later } = commit('HEAD', 'main', 'a.txt', 'two, and more')
  assert.deepEqual(combine(repo, later, both.to).branches, ['feat/b'])
  assert.equal(combine(repo, later, first.to).to, later)
  const d = commit(main, 'feat/d', 'a.txt', 'five')
  assert.throws(() => combine(repo, later, later, d), /feat\/d conflicts with main/)
})

void test('a copy is refused before anything is copied while the checkout runs a server', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'job applier copy '))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const scratch = join(import.meta.dirname, '../.pikku-runtime')
  mkdirSync(scratch, { recursive: true })
  // A dev server that runs here for real holds the same lock.
  const hold = `await (await import(${JSON.stringify(lock)})).lockDataFolder(${JSON.stringify(scratch)}).catch(() => {})
    console.log('held'); setInterval(() => {}, 1000)`
  const server = spawn(process.execPath, ['-e', hold], { stdio: ['ignore', 'pipe', 'inherit'] })
  t.after(() => server.kill())
  await once(server.stdout, 'data')
  for (const more of [['--from', home], ['--onboarding']]) {
    const { status, stderr } = spawnSync(
      process.execPath,
      ['--no-env-file', script, 'copy', ...more],
      { encoding: 'utf8', env: { ...process.env, HOME: home } },
    )
    assert.equal(status, 1)
    assert.match(stderr, /already runs a dev server/)
  }
  assert.equal(existsSync(join(home, 'Library/Caches/job-applier-dev')), false)
})

void test('live data is refused while a server holds it, then copied and migrated once', async (t) => {
  const data = mkdtempSync(join(tmpdir(), "job applier's data "))
  t.after(() => rmSync(data, { recursive: true, force: true }))
  const last = readdirSync(migrations).toSorted().at(-1)!
  await applyMigrations(join(data, 'pikku.db'), migrationsBefore(last))
  writeFileSync(join(data, 'secrets.json'), '{}')
  const dev = (...args: string[]) =>
    spawnSync(process.execPath, ['--no-env-file', script, ...args], {
      encoding: 'utf8',
      // `bun test` keeps UTC, and a process it starts would keep local time.
      env: { ...process.env, TZ: 'UTC' },
    })

  const hold = `await (await import(${JSON.stringify(lock)})).lockDataFolder(${JSON.stringify(data)})
    console.log('held'); setInterval(() => {}, 1000)`
  const app = spawn(process.execPath, ['-e', hold], { stdio: ['ignore', 'pipe', 'inherit'] })
  t.after(() => app.kill())
  await once(app.stdout, 'data')
  const refused = dev('prepare', data, '--backup')
  assert.equal(refused.status, 75)
  assert.match(refused.stderr, /already using/)
  assert.equal(readdirSync(data).includes('backups'), false)
  app.kill()
  await once(app, 'exit')

  const day = 'dev-' + new Date().toLocaleDateString('sv', { timeZone: 'UTC' })
  const copies = [`${day}-before-${last.replace('.sql', '')}.db`, `${day}.db`]
  const prepared = dev('prepare', data, '--backup')
  assert.equal(prepared.status, 0, prepared.stderr)
  assert.ok(prepared.stdout.includes('Migrations applied: ' + last))
  assert.deepEqual(readdirSync(join(data, 'backups')).toSorted(), copies)
  assert.equal(dev('prepare', data, '--backup').stdout, '')
  // Without its database or keys there is nothing to open, and nothing is made in its place.
  const empty = join(data, 'empty')
  mkdirSync(empty)
  assert.match(dev('live', '--data', empty).stderr, /Open the installed Job Applier once/)
  assert.deepEqual(readdirSync(empty), [])
})

void test('an onboarding test is a new person, never on other data, and leaves nothing', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'job applier onboarding '))
  const root = process.env.JOB_APPLIER_ROOT
  t.after(() => {
    setMachineForTests(null)
    if (root === undefined) delete process.env.JOB_APPLIER_ROOT
    else process.env.JOB_APPLIER_ROOT = root
    rmSync(home, { recursive: true, force: true })
  })
  for (const args of [
    ['live', '--onboarding'],
    ['live', '--onboarding', '--done'],
    ['copy', '--done'],
    ['copy', '--onboarding', '--from', home],
  ]) {
    const { status, stderr } = spawnSync(process.execPath, ['--no-env-file', script, ...args], {
      encoding: 'utf8',
      env: { ...process.env, HOME: home },
    })
    assert.equal(status, 1)
    assert.match(stderr, /never from live or copied data/)
  }
  // A folder that this command did not make, such as the real one, is neither used nor removed.
  const real = join(home, 'Data')
  mkdirSync(real)
  assert.throws(() => startOnboarding(real), /left alone/)
  await assert.rejects(endOnboarding(real), /left alone/)

  const folder = join(home, 'test')
  assert.equal(startOnboarding(folder), true)
  assert.equal(startOnboarding(folder), false, 'a test under way goes on')
  setMachineForTests({ env: {}, home, exists: () => false })
  const db = await freshDatabase(join(folder, 'pikku.db'))
  const { complete, guide, resume, search } = await readOnboarding(db, jobApplierPaths(folder))
  await db.destroy()
  assert.deepEqual([complete, resume, search], [false, null, null])
  assert.ok(guide)
  assert.equal(await endOnboarding(folder), true)
  assert.deepEqual([existsSync(folder), existsSync(real)], [false, true])
  assert.equal(await endOnboarding(folder), false)
})
