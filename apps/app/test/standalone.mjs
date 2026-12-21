import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'

// Exercise the browser's own API requests on the port of the unpacked executable.
const origin = `http://${process.env.HOST}:${process.env.PORT}`
const browser = await chromium.launch({ executablePath: process.env.PRINT_CHROMIUM })
try {
  const page = await browser.newPage()
  const [tracker] = await Promise.all([
    page.waitForResponse(`${origin}/editor/tracker`),
    page.goto(`${origin}/app?tab=stats`),
  ])
  assert.equal(tracker.status(), 200)
  assert.ok(Array.isArray((await tracker.json()).jobs))
  await page.getByRole('link', { name: 'Job Stats' }).waitFor()
} finally {
  await browser.close()
}
