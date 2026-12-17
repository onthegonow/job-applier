import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { comparison, originalResume, resume } from '../../src/job-applier/drafts.js'
import { fingerprint, writePrivate, writeJson } from '../../src/job-applier/storage.js'

void test('compares drafts, escapes edited text, preserves regional separation and rejects conflicting changes atomically', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'editor-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const dir = join(root, 'local/cv-editor')
  writePrivate(join(dir, 'original.png'), Buffer.from('abc'))
  assert.equal(originalResume(root), 'YWJj')
  for (const name of ['', 'us-v2']) {
    writeJson(join(dir, name, 'start.json'), { t1: 'Phone', t2: 'Summary' })
    writePrivate(
      join(dir, name, 'template.html'),
      '<a href="tel:123"><span data-field="t1"></span></a><span data-field="t2"></span>',
    )
  }
  const pair = { left: 'us', right: 'eu', mode: 'both' } as const
  comparison(pair, root)
  assert.deepEqual(comparison(undefined, root), pair)
  assert.throws(() => comparison({ ...pair, left: 'eu' }, root))
  const next = await resume('eu', { t1: ['Phone', '+1 123'], t2: ['Summary', '<test>'] }, root)
  assert.match(next.html, /href="tel:\+1123"/)
  assert.match(next.html, /&lt;test&gt;/)
  const conflict = await resume(
    'eu',
    { t1: ['Phone', 'Phone2'], t2: ['<test>', 'not written'] },
    root,
  )
  assert.deepEqual(conflict.conflicts, ['t1'])
  assert.equal(conflict.version, next.version)
  assert.equal(conflict.fields.t2, '<test>')
  assert.equal((await resume('us', undefined, root)).fields.t1, 'Phone')
  assert.equal(readdirSync(join(dir, 'history')).length, 1)
  await assert.rejects(resume('eu', { t3: ['', 'other'] }, root))
  const race = await Promise.all(
    ['one', 'two'].map((value) => resume('eu', { t2: ['<test>', value] }, root)),
  )
  assert.equal(race.filter((v) => v.conflicts.length).length, 1)
})

void test('legacy cover-letter and résumé checksums agree for accented and non-BMP text', () => {
  const doc = { z: '🥐', a: 'résumé' }
  assert.equal(
    fingerprint(doc, true),
    '87ee4f4a39dd0666415e832d741ab30092cd0880bae23058fa9412680e06c03b',
  )
  assert.equal(
    fingerprint(doc, false),
    'dd45b35ef4548967aa1bcd96563443c2732713f8c939c822d25e3bbc6751d228',
  )
})
