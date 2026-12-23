import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { comparison, resume } from '../../src/job-applier/drafts.js'
import { fingerprint, writePrivate, writeJson } from '../../src/job-applier/storage.js'

void test('compares drafts, escapes edited text, preserves regional separation and rejects conflicting changes atomically', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'editor-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const dir = join(root, 'local/cv-editor')
  for (const name of ['', 'us-main']) {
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

void test('job drafts fork only after a changed save, stay tied to one job and remember comparisons', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'editor-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const dir = join(root, 'local/cv-editor')
  for (const name of ['', 'us-main']) {
    writeJson(join(dir, name, 'draft.json'), {
      t1: 'Example Person',
      t2: 'Main text',
      t3: 'Original',
    })
    writePrivate(
      join(dir, name, 'template.html'),
      '<h1><span data-field="t1"></span></h1><span data-field="t2"></span><span data-field="t3"></span>',
    )
  }
  writeJson(join(root, 'outputs/opportunity-scout/jobs.json'), {
    42: { company: 'Example', review: { location: 'Berlin, Germany' } },
    43: { company: 'Example', review: { market: 'US remote' } },
  })
  writeJson(join(dir, 'comparison.json'), { left: 'original', right: 'us', mode: 'both' })
  assert.deepEqual(comparison(undefined, root), { left: 'eu', right: 'us', mode: 'both' })
  assert.deepEqual(comparison(undefined, root, '42'), {
    left: 'posting',
    right: 'eu',
    mode: 'right',
  })
  assert.deepEqual(comparison(undefined, root, '43'), {
    left: 'posting',
    right: 'us',
    mode: 'right',
  })
  const read = (id: string) => resume('eu', undefined, root, id)
  assert.equal((await read('42')).branched, false)
  assert.deepEqual(readdirSync(join(root, 'local')), ['cv-editor'])
  assert.equal((await resume('eu', { t2: ['Main text', 'Main text'] }, root, '42')).branched, false)
  assert.deepEqual((await resume('eu', { t2: ['Not current', 'Stale'] }, root, '42')).conflicts, [
    't2',
  ])
  assert.deepEqual(readdirSync(join(root, 'local/applications/42')), [])
  await assert.rejects(read('44'))
  const first = await resume('eu', { t2: ['Main text', 'One role'] }, root, '42')
  assert.equal(first.branched, true)
  const pair = { left: 'eu-main', right: 'eu', mode: 'both' } as const
  comparison(pair, root, '42')
  assert.deepEqual(comparison(undefined, root, '42'), pair)
  assert.throws(() => comparison(pair, root, '43'))
  await resume('eu', { t2: ['One role', 'Updated'] }, root, '42')
  assert.equal((await resume('us', undefined, root, '42')).branched, false)
  assert.equal((await read('43')).fields.t2, 'Main text')
  assert.equal((await resume('eu', undefined, root)).fields.t2, 'Main text')
  await resume('eu', { t3: ['Original', 'Updated main'] }, root)
  assert.equal((await read('42')).fields.t3, 'Original')
  assert.equal((await read('42')).fields.t2, 'Updated')
  assert.equal((await read('43')).fields.t3, 'Updated main')
  assert.equal(readdirSync(join(root, 'local/applications/42/resumes/eu/history')).length, 2)
})
