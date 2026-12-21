import assert from 'node:assert/strict'
import { test } from 'node:test'
import app from '../../../../package.json' with { type: 'json' }
import { checkUpdates, newerVersion } from '../../src/job-applier/updates.js'

void test('stable releases use numeric ordering and never prompt for downgrades', async () => {
  assert.ok(newerVersion('1.10.0', '1.9.9'))
  assert.ok(newerVersion('2.0.0', '1.99.99'))
  assert.ok(!newerVersion('1.9.9', '1.10.0'))
  const release = { tag_name: 'v' + app.version, draft: false, prerelease: false }
  assert.equal((await checkUpdates(async () => release)).available, false)
  const latest = String(Number(app.version.split('.')[0]) + 1) + '.0.0'
  assert.deepEqual(await checkUpdates(async () => ({ ...release, tag_name: 'v' + latest })), {
    installed: app.version,
    latest,
    available: true,
  })
})

void test('draft, prerelease and malformed responses cannot advertise updates', async () => {
  const release = { tag_name: 'v99.0.1', draft: false, prerelease: false }
  for (const result of [
    null,
    {},
    { ...release, prerelease: true },
    { ...release, draft: true },
    { ...release, tag_name: 'v99.0.1-beta.1' },
    { ...release, tag_name: 'https://example.org/' },
  ]) {
    assert.equal((await checkUpdates(async () => result)).latest, null)
  }
})

void test('no release, offline and unauthenticated checks return the installed version only', async () => {
  for (const error of ['HTTP 404', 'timeout', 'ENOENT', 'unauthorized: private detail']) {
    const data = await checkUpdates(async () => {
      throw new Error(error)
    })
    assert.deepEqual(data, { installed: app.version, latest: null, available: false })
  }
})
