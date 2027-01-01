import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { load } from 'cheerio'
import { renderDraft } from '../../src/job-applier/drafts.js'
import {
  assertPrinted,
  macPdfText,
  measureMacResume,
  printMacResume,
} from '../../src/job-applier/mac-pdf.js'
import { assembleResume, buildResume } from '../../src/job-applier/resumes.js'
import { jobApplierPaths, writeJson, writePrivate } from '../../src/job-applier/storage.js'
import { PageFit } from '../../src/job-applier/outline.schemas.js'
import { setEnv } from '../lib/fixtures/set-env.js'
import { fields, template } from './fixtures/invented-resume.js'

const mac = { skip: process.platform !== 'darwin', timeout: 45_000 }
const squash = (text: string) => text.replace(/\s+/g, '')

void test('every field is in the page once, and an emptied bullet or link leaves nothing', () => {
  const $ = load(renderDraft(template, fields))
  assert.equal(Object.keys(fields).length, 72)
  for (const [id, text] of Object.entries(fields)) {
    assert.equal($(`[data-field="${id}"]`).length, 1, id)
    assert.equal($(`[data-field="${id}"]`).text(), text, id)
    if (text) assert.equal($('body').text().split(text).length, 2, id)
  }
  const hidden = $('li').filter((_, li) => $(li).css('display') === 'none')
  assert.deepEqual(
    hidden.get().map((li) => $(li).find('span').attr('data-field')),
    ['t22'],
  )
  assert.equal($('[data-field="t8"]').parent().attr('href'), undefined)
  // A slot that the saved text does not know stays empty.
  assert.doesNotMatch(renderDraft(template, { ...fields, t9: undefined! }), /undefined/)
})

void test('the export prints the editor’s own text with its lines apart', mac, async (t) => {
  const paths = jobApplierPaths(mkdtempSync(join(tmpdir(), 'resume-print-')))
  t.after(() => rmSync(paths.root, { recursive: true, force: true }))
  const folder = join(paths.local, 'cv-editor')
  writePrivate(join(folder, 'template.html'), template)
  writeJson(join(folder, 'draft.json'), fields)
  // The stand-in keeps Chromium out. The Mac's own renderer prints the page that it was given.
  setEnv(t, { JOB_APPLIER_ROOT: paths.root, JOB_APPLIER_RENDER_BUN: process.execPath })
  writePrivate(
    join(paths.root, 'packages/functions/src/job-applier/pdf-renderer.ts'),
    `process.stdout.write('%PDF-')`,
  )
  const file = await buildResume(assembleResume('EU', {}, paths), paths.applier)
  const { text } = await macPdfText(
    await printMacResume(readFileSync(file.replace(/pdf$/, 'html'), 'utf8')),
  )
  for (const [id, value] of Object.entries(fields))
    if (value) assert.ok(squash(text).includes(squash(value)), id)
  assert.match(text, /Invented line 12 end\s*\n\s*Invented line 13 end\s*\n\s*Invented line 14 end/)
  assert.match(text, /An added bullet\s*\n\s*with a second line/)
})

void test('the lines that are left on the page are those that still print', mac, async () => {
  const page = (more: number) =>
    renderDraft(template, { ...fields, t71: 'More\n'.repeat(more) + 'end' })
  const measure = async (more: number) =>
    PageFit.parse(JSON.parse((await measureMacResume(page(more), 1)).toString()))
  const { linesLeft, fields: measured } = await measure(0)
  assert.ok(linesLeft > 0)
  assert.equal((await measure(linesLeft)).linesLeft, 0)
  await printMacResume(page(linesLeft))
  assert.equal((await measure(linesLeft + 1)).linesLeft, -1)
  await assert.rejects(printMacResume(page(linesLeft + 1)), /overflows at “More/)
  const t20 = measured.find(({ field }) => field === 't20')!
  assert.equal(t20.lines, 2)
  assert.ok(t20.lastLine < fields.t20.length / 2)
})

void test('a print that would lose text is refused, and names the text', mac, async (t) => {
  const print = (change: object) => printMacResume(renderDraft(template, { ...fields, ...change }))
  await assert.rejects(
    print({ t71: 'Last words '.repeat(400) }),
    /overflows at “Last words Last words/,
  )
  await assert.rejects(print({ t11: 'City\n'.repeat(5) }), /overflows at “City/)
  assert.throws(
    () => assertPrinted(renderDraft(template, fields), 'Zoë Exämple'),
    /does not show “Invented/,
  )
  const paths = jobApplierPaths(mkdtempSync(join(tmpdir(), 'resume-print-')))
  t.after(() => rmSync(paths.root, { recursive: true, force: true }))
  writePrivate(join(paths.local, 'cv-editor/template.html'), template)
  writeJson(join(paths.local, 'cv-editor/draft.json'), { ...fields, t99: 'Nowhere to go' })
  assert.throws(() => assembleResume('EU', {}, paths), /no place for “Nowhere to go”/)
})
