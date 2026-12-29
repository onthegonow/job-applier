import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

// Run only against the fresh data directory created by the standalone CI job.
const root = Bun.env.JOB_APPLIER_ROOT
const origin = Bun.env.FRONTEND_URL
assert.ok(root && origin)
const catalog = join(root, 'outputs/opportunity-scout/jobs.json')
assert.ok(!(await Bun.file(catalog).exists()), 'Use an empty test directory')
const html =
  '<!doctype html><meta charset="utf-8"><main class="page"><header><h1>Example Person</h1><div class="headline">Product Manager</div></header><p>Test résumé</p></main>'
const digest = (value) => createHash('sha256').update(value).digest('hex')
const master = join(root, 'local/resumes/published/EU')
const pdf = '%PDF-synthetic'
await Bun.write(join(master, 'resume.pdf'), pdf)
await Bun.write(join(master, 'index.html'), html)
await Bun.write(
  join(master, 'manifest.json'),
  JSON.stringify({ region: 'EU', sha256: digest(pdf), html_sha256: digest(html) }),
)
await Bun.write(
  join(root, 'outputs/opportunity-scout/archive/42/test.html'),
  '<article>Product leadership</article>',
)
await Bun.write(
  catalog,
  JSON.stringify({
    42: {
      id: '42',
      title: 'Product Manager',
      company: 'Example',
      url: 'https://www.linkedin.com/jobs/view/42/',
      review: { market: 'Berlin' },
      versions: [{ path: 'archive/42/test.html', saved: '2026-10-25' }],
    },
  }),
)
await Bun.write(
  join(root, 'local/applications/42/tailor.json'),
  JSON.stringify({ headline: 'AI Product Manager' }),
)
const runs = origin + '/job-applier/runs/'
const start = await fetch(runs + 'application', {
  method: 'POST',
  headers: { Origin: origin, 'Content-Type': 'application/json' },
  body: JSON.stringify({ jobId: '42', region: 'EU', source: 'manual' }),
})
assert.ok(start.ok, await start.clone().text())
const { runId } = await start.json()
let status
for (let i = 0; i < 120; i++) {
  status = await (await fetch(runs + runId, { headers: { Origin: origin } })).json()
  if (status.waitingForReview || status.status === 'failed') break
  await delay(500)
}
assert.ok(status.waitingForReview, JSON.stringify(status))
const result = await fetch(runs + runId + '/resume', { headers: { Origin: origin } })
const bytes = Buffer.from(await result.arrayBuffer())
assert.equal(bytes.subarray(0, 5).toString(), '%PDF-')
assert.equal(digest(bytes), status.review.resumeSha256)
assert.ok(bytes.length > 1000)
console.log('Verified rendered résumé from packaged Pikku workflow', bytes.length)

const draft = JSON.stringify({
  region: 'EU',
  title: 'Product Manager',
  company: 'Example',
  date: '2026-01-01',
  contact: { name: 'Example Person', email: 'example@example.org', website: 'example.org' },
  text: 'Dear team,\n\nI build software for medical teams.',
})
await Bun.write(join(root, 'local/applications/42/cover-letter.json'), draft)
const preview = await fetch(origin + '/editor/printCoverLetter', {
  method: 'POST',
  headers: { Origin: origin, 'Content-Type': 'application/json' },
  body: JSON.stringify({ id: '42', action: 'preview', version: digest(draft) }),
})
assert.ok(preview.ok, await preview.clone().text())
const shown = Buffer.from((await preview.json()).base64, 'base64')
assert.equal(shown.subarray(0, 5).toString(), '%PDF-')
console.log('Verified packaged cover letter preview', shown.length)
