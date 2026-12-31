import { test } from 'node:test'
import assert from 'node:assert/strict'
import { FoundUpdateInput } from '../../src/schemas/app/app.schemas.js'
import { installedVersion, saveFoundUpdate, updateStatus } from '../../src/job-applier/updates.js'
import { newerVersion } from '../../../../release/version.ts'
import { setup } from '../lib/fixtures/harness.js'

const [major = 0] = installedVersion.split('.').map(Number)

void test('versions are compared as numbers and only a higher one is newer', () => {
  for (const [candidate, installed, newer] of [
    ['0.10.0', '0.9.0', true],
    ['1.0.0', '0.99.99', true],
    ['0.0.2', '0.0.1', true],
    ['0.0.1', '0.0.1', false],
    ['0.9.0', '0.10.0', false],
    ['0.99.99', '1.0.0', false],
  ] as const)
    assert.equal(newerVersion(candidate, installed), newer, `${candidate} over ${installed}`)
})

void test('a found update is saved, replaced and cleared once installed', async (t) => {
  const { services } = await setup(t, async () => ({}))
  assert.deepEqual(await updateStatus(services), {
    installed: installedVersion,
    latest: null,
    notes: null,
    available: false,
    checkedMs: null,
  })
  const next = `${major + 1}.0.0`
  await saveFoundUpdate(services, { latest: next, notes: 'Synthetic notes' })
  const found = await updateStatus(services)
  assert.equal(found.available, true)
  assert.equal(found.notes, 'Synthetic notes')
  // After the update the saved version is the installed one.
  await saveFoundUpdate(services, { latest: installedVersion, notes: null })
  assert.equal((await updateStatus(services)).available, false)
  await saveFoundUpdate(services, { latest: null, notes: null })
  assert.equal((await updateStatus(services)).available, false)
})

void test('only a plain version is accepted from the Mac app', () => {
  for (const latest of ['1.2', 'v1.2.3', '1.2.3-beta', '01.2.3', '<b>', ''])
    assert.equal(FoundUpdateInput.safeParse({ latest, notes: null }).success, false, latest)
  assert.ok(FoundUpdateInput.safeParse({ latest: '1.2.3', notes: null }).success)
})
