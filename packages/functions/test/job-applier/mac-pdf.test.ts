import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { flowingPage, renderDraft } from '../../src/job-applier/drafts.js'
import { macPdfText, previewMacPdf, printMacResume } from '../../src/job-applier/mac-pdf.js'
import { resumeBase } from '../../src/job-applier/resume-base.js'

const page = (body: string) =>
  '<!doctype html><title>Example</title><style>@page{size:A4;margin:0}</style>' +
  `<main class="page"><header><h1>Example Person</h1></header>${body}</main>`
// The app gives macOS 15 seconds for each PDF, and these tests share the Mac with the whole suite.
const mac = { skip: process.platform !== 'darwin', timeout: 45_000 }

void test('macOS refuses a résumé that does not fit one page', mac, async () => {
  await assert.rejects(printMacResume(page('<p>Line</p>'.repeat(80))), /exceeds one page/)
  // The long line is named, not the section around it.
  const long = `<section><p data-field="t1">Short</p><p data-field="t2">${'x'.repeat(400)}</p></section>`
  await assert.rejects(printMacResume(page(long)), /overflows at “x{60}…”/)
  await assert.rejects(printMacResume('<p>No layout</p>'), /Invalid résumé layout/)
})

void test(
  'a résumé made from the person’s file runs over pages, and its text reads back',
  mac,
  async () => {
    const lines = Array.from({ length: 90 }, (_, i) => `Synthetic line ${i} end`)
    const { template, fields } = resumeBase(
      {
        name: 'Example Person',
        headline: '',
        contacts: [{ kind: 'link', text: 'example.org/person' }],
        summary: [],
        sections: [{ heading: 'Work', text: [], bullets: lines, entries: [] }],
      },
      'us',
    )
    assert.ok(template.includes(flowingPage))
    const pdf = await printMacResume(renderDraft(template, fields))
    const { text, links } = await macPdfText(pdf)
    assert.deepEqual(links, ['https://example.org/person'])
    // Every line once, and none cut between two pages.
    assert.deepEqual(text.match(/Synthetic line \d+ end/g), lines)
    await assert.rejects(previewMacPdf(pdf), /one-page/)
    assert.deepEqual(await macPdfText(Buffer.from('%PDF-1.4 damaged')), { text: '', links: [] })
  },
)

void test('macOS prints without running scripts or loading anything', mac, async (t) => {
  const { createServer } = await import('node:http')
  const requests: (string | undefined)[] = []
  const server = createServer((request, response) => {
    requests.push(request.url)
    response.end()
  })
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  t.after(() => server.close())
  const address = server.address()
  assert.ok(address && typeof address === 'object')
  const url = `http://127.0.0.1:${address.port}`
  const pdf = await printMacResume(
    page(
      `<style>@import url(${url}/css);body{background:url(${url}/background)}</style>` +
        `<link rel="stylesheet" href="${url}/link"><meta http-equiv="refresh" content="0;url=${url}/go">` +
        `<img src="${url}/image"><iframe src="${url}/frame"></iframe>` +
        `<noscript><meta http-equiv="refresh" content="0;url=${url}/noscript"></noscript>` +
        `<script>fetch('${url}/script')</script><p>Text</p>`,
    ),
  )
  assert.equal(pdf.subarray(0, 5).toString(), '%PDF-')
  assert.deepEqual(requests, [])
  assert.equal((await previewMacPdf(pdf)).subarray(1, 4).toString(), 'PNG')
})

void test('a Mac without the system renderer says so', async () => {
  const missing = '/nonexistent/osascript'
  await assert.rejects(printMacResume(page('<p>Text</p>'), missing), /macOS could not create/)
  await assert.rejects(previewMacPdf(Buffer.from('%PDF'), missing), /macOS could not create/)
})

void test('a renderer that stops early never yields a partial document', mac, async (t) => {
  const folder = mkdtempSync(join(tmpdir(), 'mac-pdf-'))
  t.after(() => rmSync(folder, { recursive: true, force: true }))
  const program = join(folder, 'renderer')
  for (const ending of [
    "printf '%%PDF-1.4 %%%%EOF'; exit 1",
    "printf '%%PDF-1.4 %%%%EOF'; kill -9 $$",
    "printf '%%PDF-1.4'; head -c 17000000 /dev/zero; printf '%%%%EOF'",
    "printf '%%PDF-1.4 cut short'",
  ]) {
    writeFileSync(program, '#!/bin/sh\n/bin/cat >/dev/null\n' + ending + '\n', { mode: 0o700 })
    await assert.rejects(printMacResume(page('<p>Text</p>'), program), /macOS could not create/)
  }
  writeFileSync(program, "#!/bin/sh\n/bin/cat >/dev/null\nprintf '%%PDF-1.4 %%%%EOF'\n")
  assert.equal((await printMacResume(page('<p>Text</p>'), program)).toString(), '%PDF-1.4 %%EOF')
})
