import { test } from 'node:test'
import assert from 'node:assert/strict'
import { previewMacPdf, printMacResume } from '../../src/job-applier/mac-pdf.js'

const page = (body: string) =>
  '<!doctype html><title>Example</title><style>@page{size:A4;margin:0}</style>' +
  `<main class="page"><header><h1>Example Person</h1></header>${body}</main>`
const mac = { skip: process.platform !== 'darwin' }

void test('macOS refuses a résumé that does not fit one page', mac, async () => {
  await assert.rejects(printMacResume(page('<p>Line</p>'.repeat(80))), /exceeds one page/)
  await assert.rejects(printMacResume(page(`<p>${'x'.repeat(400)}</p>`)), /overflows/)
  await assert.rejects(printMacResume('<p>No layout</p>'), /Invalid résumé layout/)
})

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
