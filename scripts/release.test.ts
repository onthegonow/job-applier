// The release commands, against a folder in place of the update server and with a key made
// for this run. The server itself is tested in apps/updates/test/updates.test.ts.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import app from '../package.json' with { type: 'json' }
import config from '../apps/app/src-tauri/tauri.macos.conf.json' with { type: 'json' }
import type { Release } from '../release/layout.ts'
import { folderBucket } from './release/bucket.ts'
import {
  checkBuild,
  commitFile,
  placeholderKey,
  run,
  sourceOf,
  tryServer,
  workflow,
} from './release/build.ts'
import { confirm, unfinished, type CheckRun } from './release/checks.ts'
import { checkExact, checkOnMain, cleanEnv } from './release/checkout.ts'
import { filesIn, keepFinished, keyInUse, readFinished } from './release/finished.ts'
import { checkNoneSkipped, hasPassed, keepPass, macTests } from './release/mac-tests.ts'
import { checkNext, commitInUse, promote, publish } from './release/publish.ts'
import { checkSignature } from './release/signature.ts'
import { onlyOne } from './rc-build.ts'
import { checkDataFolder, installedCommit, options, plan } from './rc-refresh.ts'

const root = resolve(import.meta.dir, '..')
const folder = mkdtempSync(join(tmpdir(), 'job-applier-release-test-'))
afterAll(() => rmSync(folder, { recursive: true, force: true }))

/** Two minisign keys and a signature, with only the part that names the key. */
const minisign = (id: string) =>
  Buffer.from(`untrusted comment: x\n${Buffer.from('ED' + id).toString('base64')}\n`).toString(
    'base64',
  )
const sameKey = () => minisign('synthet1')

let count = 0
function setUp() {
  const place = join(folder, String(count++))
  const bucket = folderBucket(place)
  const archive = join(folder, 'archive')
  const image = join(folder, 'image')
  writeFileSync(archive, 'synthetic archive')
  writeFileSync(image, 'synthetic image')
  const release = (version: string, commit = 'a'.repeat(40), signature = 'sig') =>
    publish(
      bucket,
      {
        version,
        notes: `Notes for ${version}`,
        date: '2026-12-26T00:00:00Z',
        signature: signature === 'sig' ? minisign('synthet1') : signature,
        sha256: '',
        commit,
      },
      { archive, image },
    )
  return { bucket, place, release }
}

describe('a release', () => {
  test('only moves forward, and everyone may skip a version', () => {
    const { bucket, release } = setUp()
    expect(commitInUse(bucket, 'early')).toBe(null)
    release('1.0.1', 'first')
    // The next one is checked with the key that this version's copies trust.
    expect(commitInUse(bucket, 'early')).toBe('first')
    expect(() => release('1.0.1', 'first')).toThrow('already released')
    expect(() => release('1.0.0')).toThrow('Early already has 1.0.1')
    expect(() => release('1.0')).toThrow('not a version')
    expect(() => promote(bucket, '1.0.2', sameKey)).toThrow('not been released')
    release('1.0.2')
    release('1.0.10')
    promote(bucket, '1.0.10', sameKey)
    promote(bucket, '1.0.10', sameKey)
    expect(() => promote(bucket, '1.0.2', sameKey)).toThrow('only move forward')
  })

  test('is offered last, so an upload that stops half-way is not offered and can be repeated', () => {
    const { bucket, release } = setUp()
    release('1.0.1')
    const files = { archive: join(folder, 'archive'), image: join(folder, 'image') }
    const next: Release = {
      version: '1.0.2',
      notes: '',
      date: '',
      signature: '',
      sha256: '',
      commit: 'b',
    }
    for (const failing of ['app.tar.gz', 'app.dmg', 'release.json', 'early.json']) {
      const stops = (key: string) => {
        if (key.endsWith(failing)) throw new Error('Synthetic lost connection')
      }
      const broken = {
        ...bucket,
        write: (key: string, text: string) => (stops(key), bucket.write(key, text)),
        upload: (key: string, file: string, type: string) => (
          stops(key),
          bucket.upload(key, file, type)
        ),
      }
      expect(() => publish(broken, next, files)).toThrow('Synthetic')
      expect(bucket.read('channels/early.json')).toBe('{"version":"1.0.1"}')
    }
    expect(() => checkNext(bucket, '1.0.2', 'another commit')).toThrow('another commit')
    publish(bucket, next, files)
    expect(bucket.read('channels/early.json')).toBe('{"version":"1.0.2"}')
  })
})

describe('a new updater key', () => {
  test('reaches everyone before a version that needs it', () => {
    const { bucket, release } = setUp()
    const keys: Record<string, string> = { a: minisign('old key.'), b: minisign('new key.') }
    keys.c = keys.b!
    const keyOf = (commit: string) => keys[commit]!
    release('1.0.0', 'a', keys.a)
    promote(bucket, '1.0.0', keyOf)
    // 1.1.0 brings the new key and is still signed with the old one. 1.2.0 needs it.
    release('1.1.0', 'b', keys.a)
    release('1.2.0', 'c', keys.b)
    expect(() => promote(bucket, '1.2.0', keyOf)).toThrow('another key')
    promote(bucket, '1.1.0', keyOf)
    promote(bucket, '1.2.0', keyOf)
    // A lost key: said on purpose.
    release('1.3.0', 'a', keys.a)
    expect(() => promote(bucket, '1.3.0', keyOf)).toThrow('another key')
    promote(bucket, '1.3.0', null)
  })
})

describe('the updater key', () => {
  const file = join(folder, 'signed')
  const key = join(folder, 'throwaway')
  const tauri = join(root, 'node_modules/.bin/tauri')
  let publicKey = ''
  let signature = ''
  beforeAll(() => {
    writeFileSync(file, 'synthetic archive')
    for (const path of [key, key + '-other'])
      run(tauri, ['signer', 'generate', '--ci', '--password', 'x', '--write-keys', path])
    run(tauri, ['signer', 'sign', '-f', key, '-p', 'x', '--app-version', '1.0.1', file])
    publicKey = readFileSync(key + '.pub', 'utf8')
    signature = readFileSync(file + '.sig', 'utf8')
  }, 30_000)

  test('must have signed this file for this version', () => {
    const good = { file, signature, publicKey, version: '1.0.1' }
    checkSignature(good)
    expect(() => checkSignature({ ...good, version: '1.0.2' })).toThrow('signed for version 1.0.1')
    const other = readFileSync(key + '-other.pub', 'utf8')
    expect(() => checkSignature({ ...good, publicKey: other })).toThrow('another key')
    expect(() => checkSignature({ ...good, publicKey: placeholderKey })).toThrow('expected form')
    // The version is inside the signed part, so it cannot be changed afterwards.
    const text = Buffer.from(signature, 'base64')
      .toString()
      .replace('version:1.0.1', 'version:1.0.2')
    const forged = Buffer.from(text).toString('base64')
    expect(() => checkSignature({ ...good, signature: forged, version: '1.0.2' })).toThrow(
      'does not match',
    )
    writeFileSync(file, 'changed archive')
    expect(() => checkSignature(good)).toThrow('does not match')
  })
})

describe('the app from GitHub', () => {
  test('must be the one its run built', () => {
    const place = mkdtempSync(join(folder, 'build-'))
    writeFileSync(join(place, 'app.zip'), 'synthetic app')
    const sha256 = createHash('sha256').update('synthetic app').digest('hex')
    const manifest = { commit: 'c1', version: '1.0.1', file: 'app.zip', sha256 }
    const check = (change: object, found = {}) => {
      writeFileSync(join(place, 'manifest.json'), JSON.stringify({ ...manifest, ...change }))
      const good = { headSha: 'c1', conclusion: 'success', workflowName: workflow }
      return () => checkBuild({ ...good, ...found }, place)
    }
    expect(check({})()).toEqual(manifest)
    expect(check({ commit: 'c2' })).toThrow('another commit')
    expect(check({ sha256: 'f'.repeat(64) })).toThrow('checksum')
    expect(check({ file: '../app.zip' })).toThrow('strange')
    expect(check({}, { conclusion: 'failure' })).toThrow('successful')
    expect(check({}, { workflowName: 'CI' })).toThrow('successful')
    // A release candidate can only be asked for by name, so none is ever offered as an update.
    expect(check({ channel: 'rc' })).toThrow('is the rc')
  })

  test('is refused when its signed server says its version but cannot open a database', async () => {
    const server = join(folder, 'server.sh')
    writeFileSync(
      server,
      '#!/bin/sh\n[ "$1" = version ] && echo 1.0.1 && exit\necho refused; exit 1\n',
    )
    chmodSync(server, 0o755)
    expect(tryServer(server, folder, '1.0.2')).rejects.toThrow('another version')
    expect(tryServer(server, folder, '1.0.1')).rejects.toThrow('cannot run “db migrate”')
  })

  test('is not released while the updater key is a placeholder', () => {
    const show = (path: string) => readFileSync(join(root, path.replace(/^c1:/, '')), 'utf8')
    if (config.plugins.updater.pubkey === placeholderKey)
      expect(() => sourceOf('c1', show)).toThrow('no updater key')
    else expect(sourceOf('c1', show).version).toBe(app.version)
  })
})

describe('the tests of a build', () => {
  const [commit, other] = ['a'.repeat(40), 'b'.repeat(40)]
  const check = (file: string, change: Partial<CheckRun> = {}): CheckRun => ({
    id: 1,
    path: `.github/workflows/${file}.yml`,
    event: 'push',
    head_sha: commit,
    status: 'completed',
    conclusion: 'success',
    html_url: 'https://example.test/run',
    ...change,
  })
  const running = { status: 'in_progress', conclusion: null }

  test('passed on GitHub for exactly this commit, or nothing is released', () => {
    const ci = (...changes: Partial<CheckRun>[]) =>
      unfinished([check('checks'), ...changes.map((change) => check('ci', change))], commit)
    expect(ci({})).toEqual([])
    expect(ci(running)).toEqual(['CI'])
    for (const conclusion of ['failure', 'cancelled', 'skipped', 'timed_out'])
      expect(() => ci({ conclusion })).toThrow(`CI ended with “${conclusion}”`)
    expect(() => ci()).toThrow('CI never ran')
    expect(() => ci({ head_sha: other })).toThrow('CI never ran')
    expect(() => ci({ event: 'pull_request' })).toThrow('CI never ran')
    expect(() => ci({ path: '.github/workflows/other.yml' })).toThrow('CI never ran')
    expect(() => unfinished([check('ci')], commit)).toThrow('Checks never ran')
    // Only the newest run counts, whatever the order of the list.
    expect(() => ci({ id: 3, conclusion: 'failure' }, { id: 2 })).toThrow('failure')
    expect(ci({ id: 2, conclusion: 'failure' }, { id: 3 })).toEqual([])
  })

  test('are waited for only a short time on GitHub', async () => {
    let asked = 0
    const after = (times: number) => () =>
      Promise.resolve([check('checks'), check('ci', ++asked > times ? {} : running)])
    await confirm(commit, after(2), { tries: 3, seconds: 0 })
    expect(asked).toBe(3)
    asked = 0
    expect(confirm(commit, after(9), { tries: 3, seconds: 0 })).rejects.toThrow('CI still ran')
  })

  test('that need a Mac are remembered by commit, the newest 50', () => {
    const file = join(folder, 'passes/list')
    expect(hasPassed(commit, file)).toBe(false)
    keepPass(commit, file)
    expect(hasPassed(commit, file)).toBe(true)
    expect(hasPassed(other, file)).toBe(false)
    expect(hasPassed(commit.slice(0, 7), file)).toBe(false)
    for (let i = 0; i < 50; i++) keepPass(String(i).padStart(40, '0'), file)
    expect(hasPassed(commit, file)).toBe(false)
  })

  test('that need a Mac count only for a clean checkout of their commit', () => {
    const place = mkdtempSync(join(folder, 'checkout-'))
    const git = (...args: string[]) =>
      run('git', ['-C', place, '-c', 'user.name=Test', '-c', 'user.email=t@example.test', ...args])
    git('init', '--quiet')
    writeFileSync(join(place, 'file'), 'one')
    git('add', '.')
    git('commit', '--quiet', '-m', 'one')
    const head = git('rev-parse', 'HEAD')
    checkExact(place, head)
    expect(() => checkExact(place, other)).toThrow('not on')
    // It also has to be on main.
    git('branch', 'released')
    checkOnMain(head, place, 'released')
    git('commit', '--quiet', '--allow-empty', '-m', 'only here')
    const ahead = git('rev-parse', 'HEAD')
    expect(() => checkOnMain(ahead, place, 'released')).toThrow('is not on released')
    git('reset', '--quiet', '--hard', head)
    writeFileSync(join(place, 'file'), 'two')
    expect(() => checkExact(place, head)).toThrow('changes that are not in')
    git('checkout', '--quiet', 'file')
    writeFileSync(join(place, 'new'), '')
    expect(() => checkExact(place, head)).toThrow('changes that are not in')
  })

  test('and a build here are told nothing of this shell', () => {
    expect(Object.keys(cleanEnv())).toEqual(['PATH', 'HOME', 'USER', 'TMPDIR', 'LANG'])
  })

  test('that need a Mac are found by what they say, and none may be skipped', () => {
    const found = macTests(root)
    for (const file of ['lib/preview', 'job-applier/mac-pdf', 'lib/data-lock'])
      expect(found).toContain(`packages/functions/test/${file}.test.ts`)
    expect(found).not.toContain('scripts/mac-app.test.ts')
    expect(found.every((file) => existsSync(join(root, file)))).toBe(true)
    checkNoneSkipped(' 96 pass\n 0 skip\n 0 fail')
    expect(() => checkNoneSkipped(' 95 pass\n 1 skip')).toThrow('1 skip')
    expect(() => checkNoneSkipped('(skip) a real browser')).toThrow('a real browser')
  })
})

describe('a finished release', () => {
  const release = { version: '1.0.1', commit: 'c1', builtBy: 'this Mac', signature: 's' }
  function keep() {
    const files = { archive: join(folder, 'new.tar.gz'), image: join(folder, 'new.dmg') }
    writeFileSync(files.archive, 'synthetic archive')
    writeFileSync(files.image, 'synthetic image')
    const place = join(folder, 'finished')
    return { place, kept: keepFinished(place, { ...release, dryRun: false }, files) }
  }

  test('is published as the files that were tested, and no other', () => {
    const { place, kept } = keep()
    expect(kept.archive).toBe(createHash('sha256').update('synthetic archive').digest('hex'))
    expect(readFinished(place)).toEqual(kept)
    for (const file of Object.values(filesIn(place))) {
      keep()
      writeFileSync(file, 'another build')
      expect(() => readFinished(place)).toThrow('not the file that was tested')
    }
    // Without its record, which is written last, nothing says that it was tested.
    keep()
    rmSync(join(place, 'finished.json'))
    expect(() => readFinished(place)).toThrow('no finished release')
  })

  test('is signed for the key that installed copies trust', () => {
    const { bucket, release } = setUp()
    expect(keyInUse(bucket, 'own')).toBe('own')
    release('1.0.1', run('git', ['-C', root, 'rev-parse', 'HEAD']))
    expect(keyInUse(bucket, 'own', () => {})).toBe(config.plugins.updater.pubkey)
  })
})

describe('refreshing the release candidate', () => {
  test('takes only its own options', () => {
    const none = { empty: false, install: true, notarized: false, help: false, trial: null }
    expect(options([])).toEqual(none)
    expect(options(['--empty']).empty).toBe(true)
    expect(options(['--notarized', '--no-install']).install).toBe(false)
    expect(() => options(['--no-install'])).toThrow('needs --notarized')
    expect(options(['--help']).help).toBe(true)
    expect(() => options(['--empty', '--no-install'])).toThrow('not both')
    expect(() => options(['--force'])).toThrow('--force')
    expect(() => options(['123'])).toThrow()
    const trial = (home: string, port: string) => options(['--home', home, '--port', port]).trial
    expect(trial('/tmp/a', '47311')).toEqual({
      home: '/tmp/a',
      port: 47311,
      app: '/tmp/a/Job Applier RC.app',
    })
    for (const port of ['7104', '7204', '7205', '7304'])
      expect(() => trial('/tmp/a', port)).toThrow('another Job Applier')
    expect(() => trial('a', '47311')).toThrow('full path')
    expect(() => options(['--port', '47311'])).toThrow('both')
    expect(() => options(['--notarized', '--home', '/tmp/a', '--port', '47311'])).toThrow(
      'Leave out',
    )
  })

  test('waits while another one runs', () => {
    if (process.platform !== 'darwin') return
    const place = mkdtempSync(join(folder, 'lock-'))
    const said: string[] = []
    const other = Bun.spawn(['/usr/bin/lockf', '-k', join(place, 'refresh.lock'), '/bin/cat'], {
      stdin: 'pipe',
      stdout: 'pipe',
    })
    const held = () =>
      Bun.spawnSync(['/usr/bin/lockf', '-skt', '0', join(place, 'refresh.lock'), '/usr/bin/true'])
        .exitCode !== 0
    while (!held()) Bun.sleepSync(10)
    onlyOne(() => {
      said.push('waits')
      other.kill()
    }, place)
    expect(said).toEqual(['waits'])
    expect(held()).toBe(true)
  })

  test('builds only the newest main, and only when it is not installed yet', () => {
    const [main, older] = ['a'.repeat(40), 'b'.repeat(40)]
    expect(() => plan({ head: older, main, installed: main, empty: false })).toThrow('origin/main')
    expect(plan({ head: main, main, installed: null, empty: false })).toBe('build')
    expect(plan({ head: main, main, installed: older, empty: true })).toBe('build')
    expect(plan({ head: main, main, installed: main, empty: false })).toBe('nothing')
    expect(plan({ head: main, main, installed: main, empty: true })).toBe('empty')
  })

  test('reads the commit from the app, and an app without one is unknown', () => {
    const app = mkdtempSync(join(folder, 'installed-'))
    expect(installedCommit(app)).toBe(null)
    mkdirSync(join(app, 'Contents/Resources'), { recursive: true })
    writeFileSync(join(app, commitFile), 'c'.repeat(40) + '\n')
    expect(installedCommit(app)).toBe('c'.repeat(40))
    writeFileSync(join(app, commitFile), 'half')
    expect(installedCommit(app)).toBe(null)
  })

  test('empties the candidate’s own data folder and no other', () => {
    const home = realpathSync(mkdtempSync(join(folder, 'home-')))
    const support = join(home, 'Library/Application Support')
    const own = join(support, 'Job Applier RC')
    mkdirSync(join(support, 'Job Applier/Data'), { recursive: true })
    // Nothing there yet is fine.
    expect(checkDataFolder(join(own, 'Data'), home)).toBe(join(own, 'Data'))
    for (const other of [
      join(support, 'Job Applier/Data'),
      own,
      support,
      join(own, 'Data/local'),
      `${own}/../Job Applier/Data`,
      `${own}/Data/`,
      '',
    ])
      expect(() => checkDataFolder(other, home)).toThrow('Only')
    // A link at any level could lead to the real data.
    symlinkSync(join(support, 'Job Applier'), own)
    expect(() => checkDataFolder(join(own, 'Data'), home)).toThrow('link')
    rmSync(own)
    mkdirSync(own)
    expect(checkDataFolder(join(own, 'Data'), home)).toBe(join(own, 'Data'))
    symlinkSync(join(support, 'Job Applier/Data'), join(own, 'Data'))
    expect(() => checkDataFolder(join(own, 'Data'), home)).toThrow('link')
  })
})
