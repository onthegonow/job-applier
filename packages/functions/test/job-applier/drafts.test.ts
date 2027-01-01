import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  applyChanges,
  ensureResumeReady,
  comparison,
  renderDraft,
  resume,
  withBullets,
} from '../../src/job-applier/drafts.js'
import { fingerprint, writePrivate, writeJson } from '../../src/job-applier/storage.js'
import { skipRetryDelays } from '../lib/fixtures/quick-retries.js'

void test('compares drafts, escapes edited text, preserves regional separation and rejects conflicting changes atomically', async (t) => {
  skipRetryDelays(t)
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

void test('inserted bullets stay ordered, escaped, scoped and removable after reopening', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'editor-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const dir = join(root, 'local/cv-editor')
  writeJson(join(dir, 'draft.json'), { t1: 'Name', t2: 'First', t3: 'Last' })
  writePrivate(
    join(dir, 'template.html'),
    '<p><span data-field="t1"></span></p><ul><li><span data-field="t2"></span></li><li><span data-field="t3"></span></li></ul>',
  )
  await assert.rejects(resume('eu', { t1b5: ['', 'Invalid'] }, root))
  await resume('eu', { t2b5: ['', 'Third'], t2b25: ['', 'Second <safe>'] }, root)
  const saved = await resume('eu', undefined, root)
  assert.match(saved.html, /First.*Second &lt;safe&gt;.*Third.*Last/)
  assert.deepEqual((await resume('eu', { t2b5: ['', 'Conflict'] }, root)).conflicts, ['t2b5'])
  const removed = await resume('eu', { t2b5: ['Third', ''] }, root)
  assert.ok(!removed.html.includes('t2b5'))
  assert.equal(removed.fields.t2b25, 'Second <safe>')
})

void test('a bullet of several fields is split with its markup, and joined again', () => {
  const slot = (id: string) => `<span data-field="${id}"></span>`
  const pair = (a: string, b: string) => `<strong>${slot(a)}</strong>: ${slot(b)}`
  const template = `<style></style><ul><li>${pair('t1', 't2')}; ${pair('t3', 't4')}</li></ul><p>${slot('t5')}</p>`
  const fields = { t1: 'Bread', t2: 'baked it', t3: 'Cakes', t4: 'sold them', t5: 'Oven' }
  const bullets = (more: Record<string, string>) =>
    [
      ...renderDraft(template, { ...fields, ...more }).matchAll(
        /<li( style[^>]*)?[^>]*>(.*?)<\/li>/g,
      ),
    ].flatMap(([, hidden, html]) =>
      hidden ? [] : html.replace(/<\/?span[^>]*>/g, '').replace('<strong></strong>', ''),
    )
  const [first, second] = ['<strong>Bread</strong>: baked it', '<strong>Cakes</strong>: sold them']
  assert.deepEqual(bullets({}), [first + '; ' + second])
  assert.deepEqual(bullets({ t2b5: '\n' }), [first, second])
  assert.match(withBullets(template, { t2b5: '\n' }), /<li data-gap="; ">/)
  assert.deepEqual(bullets({ t2: 'baked', t2b5: 'it' }), [
    '<strong>Bread</strong>: baked',
    'it; ' + second,
  ])
  assert.deepEqual(bullets({ t3: 'Ca', t3b5: 'kes' }), [
    first + '; <strong>Ca</strong>',
    '<strong>kes</strong>: sold them',
  ])
  assert.deepEqual(bullets({ t1: '', t1b5: 'Bread' }).at(-1), first + '; ' + second)
  // An empty one above, one below, and a second split of the same line.
  assert.deepEqual(bullets({ t2b5: 'Mine', t2b75: '\n', t4b5: 'Last' }), [
    first,
    'Mine',
    second,
    'Last',
  ])
  assert.deepEqual(bullets({ t1b5: '\n', t2b5: '\n' }), [
    '<strong>Bread</strong>',
    'baked it',
    second,
  ])

  const edited: Record<string, string> = { ...fields }
  const change = (page: string, id: string, before: string, after: string) =>
    applyChanges(page, edited, { [id]: [before, after] })
  assert.throws(() => change(template, 't5b5', '', 'No bullet'))
  change(template, 't2b5', '', '\n')
  assert.equal(edited.t2b5, '\n')
  change(template, 't2b5', '\n', '')
  assert.deepEqual(edited, fields)
  // Behind the last field, and in a template that was split by hand, there is nothing to split.
  change(template, 't4b5', '', '\n')
  const byHand = template.replace('; ', '</li><li>')
  change(byHand, 't2b5', '', '\n')
  assert.deepEqual(edited, fields)
  assert.equal(withBullets(byHand, fields), byHand)
})

void test('enterprise parent supplies only its assigned EU draft and regeneration', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'editor-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const { parentSnapshot, enterpriseAvailable } = await import('../../src/job-applier/drafts.js')
  const { digest } = await import('../../src/job-applier/storage.js')
  const dir = join(root, 'local/cv-editor')
  for (const name of ['', 'eu-enterprise', 'us-main']) {
    writeJson(join(dir, name, 'draft.json'), { t1: name || 'main' })
    writePrivate(join(dir, name, 'template.html'), '<p><span data-field="t1"></span></p>')
  }
  writeJson(join(root, 'outputs/opportunity-scout/jobs.json'), {
    42: { company: 'A' },
    43: { company: 'A' },
  })
  writeJson(join(root, 'local/applications/42/resumes/eu/parent.json'), 'eu-enterprise')
  assert.equal(enterpriseAvailable(root, '42'), true)
  assert.equal(enterpriseAvailable(root, '43'), false)
  assert.equal((await resume('eu', undefined, root, '43')).fields.t1, 'main')
  assert.equal((await resume('us', undefined, root, '42')).fields.t1, 'us-main')
  const job = await resume('eu', { t1: ['eu-enterprise', 'Job'] }, root, '42')
  await resume('eu-enterprise', { t1: ['eu-enterprise', 'Updated'] }, root)
  assert.equal((await resume('eu', undefined, root, '42')).fields.t1, 'Job')
  const source = parentSnapshot('eu', root, '42')
  const regenerated = await resume(
    'eu',
    {},
    root,
    '42',
    job.version,
    digest(source.template + source.raw),
  )
  assert.equal(regenerated.fields.t1, 'Updated')
  assert.equal((await resume('eu', undefined, root)).fields.t1, 'main')
})

void test('resume planning carries the whole parent, full posting and saved priority order into both agents', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'editor-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const { planResume } = await import('../../src/job-applier/outline.js')
  const { jobApplierPaths, digest } = await import('../../src/job-applier/storage.js')
  const paths = jobApplierPaths(root)
  const dir = join(paths.local, 'cv-editor/eu-enterprise')
  writeJson(join(paths.opportunities, 'jobs.json'), {
    42: {
      title: 'Product Manager',
      company: 'Test',
      versions: [{ path: 'archive/42/job.html', saved: '2026-10-25' }],
    },
  })
  const html = '<article><p>First line</p><p>Last line</p></article>'
  writePrivate(join(paths.opportunities, 'archive/42/job.html'), html)
  writeJson(join(paths.local, 'applications/42/resumes/eu/parent.json'), 'eu-enterprise')
  writePrivate(
    join(dir, 'template.html'),
    '<main class="page"><header><span data-field="t1"></span><div class="headline"><span data-field="t2"></span></div></header><article><li><span data-field="t3"></span></li></article><footer><span data-field="t4"></span></footer></main>',
  )
  writeJson(join(dir, 'draft.json'), {
    t1: 'Name',
    t2: 'Product Leader',
    t3: 'Built tools.',
    t4: 'Education',
  })
  const requirements = ['Last line', 'First line'].map((text, i) => ({
    text,
    quote: text,
    rank: i + 1,
    id: String(i),
    importance: 'required' as const,
    kind: 'qualification' as const,
  }))
  const key = { id: '42', region: 'EU' as const }
  const evidence = {
    ...{ companyInfo: '', sourceHash: digest(html), notes: [], answers: [], requirements },
  }
  const { snapshot } = await planResume(key, evidence, paths)
  assert.deepEqual(snapshot.requirements, requirements)
  assert.equal(snapshot.resume, 'Name\nProduct Leader\nBuilt tools.\nEducation')
  assert.deepEqual(
    snapshot.editable.map((f) => f.field),
    ['t2', 't3'],
  )
  assert.equal(snapshot.description, 'First line\nLast line')

  // The job's own copy, with a line the person rewrote and one they added, is what counts from then on.
  const edits = {
    t1: ['Name', 'Name'],
    t3: ['Built tools.', 'Built ovens.'],
    t3b5: ['', 'Holds a permit.'],
  }
  await resume('eu', edits, root, '42')
  const { view, snapshot: own } = await planResume(key, evidence, paths)
  assert.equal(own.resume, 'Name\nProduct Leader\nBuilt ovens.\nHolds a permit.\nEducation')
  assert.deepEqual(own.editable.slice(1), [
    { field: 't3', text: 'Built ovens.' },
    { field: 't3b5', text: 'Holds a permit.' },
  ])
  // The lines they decided on are named, so that no suggestion only rewords them.
  assert.deepEqual([snapshot.settled, own.settled], [undefined, ['t3', 't3b5']])
  assert.notEqual(own.contextHash, snapshot.contextHash)
  assert.notEqual(own.source, snapshot.source)
  assert.equal(view.version, own.version)
  const { fields } = await resume('eu-enterprise', undefined, root)
  assert.equal(fields.t3, 'Built tools.')
})

void test('review decisions stay local to the job and accepted or typed prompts block readiness', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'editor-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const dir = join(root, 'local/cv-editor')
  writeJson(join(dir, 'draft.json'), { t1: 'Original', t2: 'Other' })
  writePrivate(
    join(dir, 'template.html'),
    '<span data-field="t1"></span><span data-field="t2"></span>',
  )
  writeJson(join(root, 'outputs/opportunity-scout/jobs.json'), {
    42: { company: 'Example' },
    43: { company: 'Other' },
  })
  const read = () => resume('eu', undefined, root, '42')
  const ready = () => ensureResumeReady(root, '42', 'EU')
  const draft = await resume(
    'eu',
    { t1: ['Original', 'Proposal'], t2: ['Other', 'Second'] },
    root,
    '42',
  )
  ready()
  const decision = { field: 't1', run: 'a' }
  const text = 'Proposal [[give KPI]]'
  await resume('eu', { t1: ['Proposal', text] }, root, '42', draft.version, undefined, decision)
  assert.equal((await read()).resolved.t1, 'a')
  assert.throws(ready, /placeholders/)
  ensureResumeReady(root, '43', 'EU')
  await assert.rejects(
    resume('eu', { t1: [text, 'Original'] }, root, '42', draft.version, undefined, decision),
  )
  const saved = await resume(
    'eu',
    { t2: ['Second', 'Other'] },
    root,
    '42',
    (await read()).version,
    undefined,
    { field: 't2', run: 'a' },
  )
  assert.deepEqual(saved.fields, { t1: text, t2: 'Other' })
  const undo = await resume(
    'eu',
    { t1: [text, 'Proposal'] },
    root,
    '42',
    saved.version,
    undefined,
    { ...decision, reopen: true },
  )
  assert.equal(undo.resolved.t1, undefined)
  assert.equal(undo.resolved.t2, 'a')
  ready()
  await resume('eu', { t1: ['Proposal', text] }, root, '42', undo.version, undefined, decision)
  assert.throws(ready, /placeholders/)
  await resume('eu', { t1: [text, 'Verified'] }, root, '42')
  const review = (version: string, reopen: boolean) =>
    resume(
      'eu',
      { t1: ['Verified', 'Verified'], t2: ['Other', 'Other'] },
      root,
      '42',
      version,
      undefined,
      undefined,
      ['t1', 't2'].map((field) => ({ field, run: 'batch', reopen })),
    )
  await assert.rejects(review(draft.version, false))
  const rejected = await review((await read()).version, false)
  assert.deepEqual(rejected.resolved, { t1: 'batch', t2: 'batch' })
  assert.deepEqual((await review(rejected.version, true)).resolved, {})
  assert.deepEqual((await read()).fields, { t1: 'Verified', t2: 'Other' })
  ready()
  await resume('eu', { t2: ['Other', '[[manual]]'] }, root, '42')
  assert.throws(ready, /placeholders/)
})
