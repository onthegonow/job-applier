import assert from 'node:assert/strict'
import app from '../../../package.json' with { type: 'json' }
import { chromium } from 'playwright-core'

// Exercise the browser's own API requests on the port of the unpacked executable.
const origin = `http://${process.env.HOST}:${process.env.PORT}`
const browser = await chromium.launch({ executablePath: process.env.PRINT_CHROMIUM })
try {
  const page = await browser.newPage()
  const [updates, tracker] = await Promise.all([
    page.waitForResponse(`${origin}/editor/updates`),
    page.waitForResponse(`${origin}/editor/tracker`),
    page.goto(`${origin}/app?tab=stats`),
  ])
  assert.equal(updates.status(), 200)
  assert.equal((await updates.json()).installed, app.version)
  assert.equal(tracker.status(), 200)
  assert.ok(Array.isArray((await tracker.json()).jobs))
  // A new install asks for an assistant first, and "Later" leaves the app usable.
  await page.getByRole('dialog').getByRole('button', { name: 'Later' }).click()
  await page.getByRole('link', { name: 'Job Stats' }).waitFor()
} finally {
  await browser.close()
}
