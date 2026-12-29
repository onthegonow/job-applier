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
  // A new install is usable at once: the setup is steps on a page, with no dialog in the way.
  await page.getByRole('link', { name: 'Job Stats' }).waitFor()
  await page.getByRole('link', { name: 'Settings', exact: true }).click()
  await page.getByRole('heading', { name: 'Settings', exact: true }).waitFor()
  await page.getByRole('button', { name: 'Close Main résumé' }).waitFor()
  assert.equal(await page.getByRole('dialog').count(), 0)
} finally {
  await browser.close()
}
