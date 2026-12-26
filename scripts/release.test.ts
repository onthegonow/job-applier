// The invite gate and the release commands, against a folder in place of the bucket and
// with a key made for this run.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
  chmodSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import app from '../package.json' with { type: 'json' }
import config from '../apps/app/src-tauri/tauri.macos.conf.json' with { type: 'json' }
import { gate } from '../release/gate/worker.ts'
import { codePattern, type Release } from '../release/layout.ts'
import settings from '../release/settings.json' with { type: 'json' }
import { folderBucket, r2Bucket } from './release/bucket.ts'
import { checkBuild, placeholderKey, run, sourceOf, tryServer, workflow } from './release/build.ts'
import { addInvite, listInvites, newCode, turnOff } from './release/invites.ts'
import { checkNext, commitInUse, promote, publish } from './release/publish.ts'
import { checkSignature } from './release/signature.ts'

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
  const names = join(place, 'private/names.json')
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
  /** Cloudflare's bucket as the gate sees it. */
  const served = {
    get: async (key: string) => {
      const path = join(place, key)
      if (!existsSync(path)) return null
      const file = Bun.file(path)
      return { body: file.stream(), size: file.size, json: () => file.json() }
    },
  }
  const ask = (path: string, code?: string, method = 'GET') =>
    gate(
      new Request(settings.updateOrigin + path, {
        method,
        headers: code ? { Authorization: `Bearer ${code}` } : {},
      }),
      served,
    )
  const offer = async (code: string, current = '1.0.0') => {
    const response = await ask(`/v1/updates/darwin/aarch64/${current}`, code)
    return response.status === 200
      ? ((await response.json()) as { version: string }).version
      : response.status
  }
  return { bucket, names, place, release, ask, offer }
}

describe('the invite gate', () => {
  test('gives nothing without an invite that is on', async () => {
    const { bucket, names, release, ask } = setUp()
    release('1.0.1')
    const code = await addInvite(bucket, names, 'Robin', 'early')
    const paths = [
      '/v1/invite',
      '/v1/updates/darwin/aarch64/1.0.0',
      '/v1/releases/1.0.1/app.tar.gz',
      '/v1/anything',
    ]
    for (const path of paths) {
      for (const wrong of [undefined, 'short', newCode(), '../channels/early'])
        expect((await ask(path, wrong)).status).toBe(401)
    }
    expect((await ask('/v1/invite', code)).status).toBe(204)
    turnOff(bucket, names, 'Robin')
    for (const path of paths) expect((await ask(path, code)).status).toBe(401)
    expect((await ask(`/install/${code}`)).status).toBe(401)
    expect((await ask('/install/../channels/early.json')).status).toBe(404)
  })

  test('answers in the form the updater reads', async () => {
    const { bucket, names, release, ask } = setUp()
    release('1.0.1')
    const code = await addInvite(bucket, names, 'Robin', 'early')
    const found = await ask('/v1/updates/darwin/aarch64/1.0.0', code)
    expect(found.headers.get('cache-control')).toBe('private, no-store')
    const body = (await found.json()) as Record<string, string>
    expect(body).toEqual({
      version: '1.0.1',
      notes: 'Notes for 1.0.1',
      pub_date: '2026-12-26T00:00:00Z',
      url: `${settings.updateOrigin}/v1/releases/1.0.1/app.tar.gz`,
      signature: minisign('synthet1'),
    })
    const archive = await ask(new URL(body.url!).pathname, code)
    expect(archive.headers.get('content-length')).toBe('17')
    expect(await archive.text()).toBe('synthetic archive')
    const image = await ask(`/install/${code}`)
    expect(image.headers.get('content-disposition')).toContain('Job Applier 1.0.1.dmg')
    expect(await image.text()).toBe('synthetic image')
    expect((await ask('/v1/updates/darwin/aarch64/1.0.0', code, 'POST')).status).toBe(405)
  })

  test('offers each channel its own version and never an older one', async () => {
    const { bucket, names, release, ask, offer } = setUp()
    const early = await addInvite(bucket, names, 'Robin', 'early')
    const everyone = await addInvite(bucket, names, 'Sam', 'everyone')
    expect(await offer(early)).toBe(204)
    expect((await ask(`/install/${everyone}`)).status).toBe(404)
    release('1.0.1')
    expect(await offer(early)).toBe('1.0.1')
    expect(await offer(everyone)).toBe(204)
    // Everyone cannot fetch what only Early has, even by its address.
    expect((await ask('/v1/releases/1.0.1/app.tar.gz', everyone)).status).toBe(404)
    promote(bucket, '1.0.1', sameKey)
    expect(await offer(everyone)).toBe('1.0.1')
    expect((await ask('/v1/releases/1.0.1/app.tar.gz', everyone)).status).toBe(200)
    for (const current of ['1.0.1', '1.1.0', '2.0.0']) expect(await offer(early, current)).toBe(204)
    expect(await offer(early, 'nonsense')).toBe(400)
    expect((await ask('/v1/updates/windows/x86_64/1.0.0', early)).status).toBe(204)
  })
})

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

  test('a lost connection is never taken for an empty bucket', () => {
    const answering = (status: number, stdout: string, stderr: string) =>
      r2Bucket(() => ({ status, stdout, stderr }))
    expect(answering(0, '{"version":"1.0.1"}', '').read('x')).toBe('{"version":"1.0.1"}')
    expect(answering(1, '', 'ERROR The specified key does not exist.').read('x')).toBe(null)
    const lost = answering(1, '', 'fetch failed')
    expect(() => checkNext(lost, '1.0.0', 'a')).toThrow('did not answer')
    expect(() => lost.write('x', '')).toThrow('refused')
  })
})

describe('an invite', () => {
  test('leaves only a hash, a channel and on or off in the bucket', async () => {
    const { bucket, names, place } = setUp()
    const code = await addInvite(bucket, names, 'Robin Example', 'early')
    expect(code).toMatch(codePattern)
    const [stored, ...more] = [...new Bun.Glob('invites/*').scanSync(place)]
    expect(more).toEqual([])
    expect(stored).toContain(createHash('sha256').update(code).digest('hex'))
    expect(bucket.read(stored!)).toBe('{"channel":"early","active":true}')
    const kept = readFileSync(names, 'utf8')
    expect(kept).toContain('Robin Example')
    expect(kept).not.toContain(code)
    expect(statSync(names).mode & 0o777).toBe(0o600)
  })

  test('is one for each name until it is turned off', async () => {
    const { bucket, names } = setUp()
    await addInvite(bucket, names, 'Robin', 'early')
    expect(addInvite(bucket, names, 'Robin', 'early')).rejects.toThrow('already has')
    turnOff(bucket, names, 'Robin')
    expect(listInvites(names)[0]).toMatch(/^off {2}early .*Robin$/)
    await addInvite(bucket, names, 'Robin', 'everyone')
    expect(listInvites(names)).toHaveLength(2)
    expect(() => turnOff(bucket, names, 'Sam')).toThrow('Nobody here')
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
