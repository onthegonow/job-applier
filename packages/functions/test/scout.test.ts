import assert from 'node:assert/strict'
import { afterEach, beforeEach, test } from 'node:test'
import { mkdtempSync, readFileSync, writeFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { skipRetryDelays } from './lib/fixtures/quick-retries.js'
import { jobApplierPaths, writeJson } from '../src/job-applier/storage.js'
import {
  archiveIntake,
  archiveOpportunity,
  getIntake,
  jobIdFor,
  listScoutJobs,
  newIntake,
  rankOpportunity,
  readIntake,
  receiveIntake,
  refreshOpportunities,
  reviewArchivedBatch,
  type CapturedPosting,
  type PostingReview,
} from '../src/job-applier/scout.js'
import { buildTrackerPlan } from '../src/job-applier/sheets-plan.js'

const profile = {
  weights: { fit: 45, network: 10, priority: 20, location: 10 },
  networkCap: 1,
  priority: ['Pharmaceuticals', 'Robotics', 'Series A'],
  markets: { Local: 1 },
}
const review: PostingReview = {
  fit: 4,
  tags: ['Robotics'],
  market: 'Local',
  age: 'Today',
  location: 'City',
  mode: 'Hybrid',
  reason: 'Matches enterprise work',
  check: 'Confirm availability',
}
const id = '123456'
let root: string
let paths: ReturnType<typeof jobApplierPaths>

function sample(body = 'Work on software. '.repeat(25)): CapturedPosting {
  return {
    title: 'Product Lead',
    header: 'Example\nProduct Lead\nCity · 2 days ago\nApply',
    url: 'https://www.linkedin.com/jobs/view/' + id + '/',
    body: 'About the job\n' + body,
    html: '<h2>About the job</h2><p onclick="bad()">' + body + '</p><img src="local">',
  }
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'pikku-scout-'))
  paths = jobApplierPaths(root)
  writeJson(join(paths.local, 'profile.json'), profile)
})
afterEach(() => rmSync(root, { force: true, recursive: true }))

void test('sanitizes the archive and keeps a byte-exact inert copy', () => {
  const item = sample()
  const [job] = refreshOpportunities([item], { [id]: review }, paths)
  const path = join(paths.opportunities, job!.versions[0]!.path)
  const html = readFileSync(path, 'utf8')
  assert.ok(!html.includes('onclick'))
  assert.ok(!html.includes('<img'))
  assert.ok(html.includes(Buffer.from(item.html).toString('base64')))
  assert.equal(statSync(path).mode & 0o777, 0o600)
  const [second] = refreshOpportunities(
    [{ ...item, header: 'Example\nProduct Lead\nCity · 3 days ago\nSave' }],
    {},
    paths,
  )
  assert.equal(second!.versions.length, 1)
  assert.deepEqual(second!.review, review)
  const [changed] = refreshOpportunities([sample('New requirements. '.repeat(25))], {}, paths)
  assert.equal(changed!.versions.length, 2)
  assert.equal(changed!.review, undefined)
  assert.equal(readFileSync(path, 'utf8'), html)
})

void test('an old review that cannot be scored stays as it is and stops no other posting', () => {
  const file = join(paths.opportunities, 'jobs.json')
  const other = { ...sample(), url: 'https://www.linkedin.com/jobs/view/9000000001/' }
  const { age: _age, fit: _fit, ...older } = review
  for (const old of [older, { ...review, mutual: 2 }, { ...review, tags: ['Series A'] }]) {
    rmSync(file, { force: true })
    refreshOpportunities([sample()], { [id]: review }, paths)
    const catalog = JSON.parse(readFileSync(file, 'utf8'))
    Object.assign(catalog[id], { review: old, score: 41 })
    writeFileSync(file, JSON.stringify(catalog))
    assert.equal(refreshOpportunities([other], {}, paths).length, 2)
    assert.deepEqual(JSON.parse(readFileSync(file, 'utf8'))[id], catalog[id])
    // A review that is given now is still checked in full.
    assert.throws(() => refreshOpportunities([sample()], { [id]: old }, paths))
  }
})

void test('saves a posting from any site under an ID made from its address', () => {
  const url = 'https://jobs.example.com/openings/product-lead?gh_jid=77'
  const text = 'Lead the product team. '.repeat(20)
  const item = { ...sample(), url, body: text, html: '<section><p>' + text + '</p></section>' }
  const [job] = refreshOpportunities([item], {}, paths)
  assert.match(job!.id, /^9\d{14}$/)
  assert.equal(job!.id, jobIdFor(url + '#apply'))
  assert.notEqual(job!.id, jobIdFor('https://jobs.example.com/openings/product-lead?gh_jid=78'))
  assert.equal(job!.url, url)
  assert.equal(job!.location, 'City')
  const html = readFileSync(join(paths.opportunities, job!.versions[0]!.path), 'utf8')
  assert.ok(html.includes('jobs.example.com &nbsp; / &nbsp; ' + job!.id))
  // LinkedIn's own number stays the ID, however the address is written.
  assert.equal(jobIdFor('https://linkedin.com/jobs/view/42/?trk=x'), '42')
  assert.throws(() =>
    refreshOpportunities([{ ...item, url: 'http://jobs.example.com/a' }], {}, paths),
  )
})

void test('refuses incomplete captures and mismatched review evidence before writing', () => {
  for (const bad of [
    { ...sample(), body: 'About the job' },
    { ...sample(), html: '<h2>About the job</h2>' },
    { ...sample(), body: sample().body + '… more' },
  ])
    assert.throws(() => refreshOpportunities([bad], {}, paths))
  assert.throws(
    () =>
      refreshOpportunities(
        [sample()],
        { [id]: { ...review, tags: ['Series A'], fundingEvidence: 'closed Series A' } },
        paths,
      ),
    /exact Series A/,
  )
  assert.throws(() => refreshOpportunities([sample()], { 999: review }, paths), /capture batch/)
  assert.deepEqual(listScoutJobs(paths), [])
})

void test('caps direct connections at one and leaves mutual connections unscored', () => {
  assert.equal(rankOpportunity(review, profile), 66)
  assert.equal(rankOpportunity({ ...review, direct: 1 }, profile), 76)
  assert.equal(rankOpportunity({ ...review, direct: 50, fit: 5 }, profile), 85)
  assert.equal(rankOpportunity({ ...review, mutual: 80, contact: 'Recruiter' }, profile), 66)
  assert.throws(() => rankOpportunity({ ...review, direct: -1 }, profile))
  assert.throws(() => rankOpportunity({ ...review, mutual: 2 }, profile), /contact/)
})

void test('plans a separate sort and preserves the tracker fields a person edits', () => {
  const jobs = refreshOpportunities([sample()], { [id]: review }, paths)
  const newRows = buildTrackerPlan(jobs, [], profile, 0)
  assert.equal(newRows.writes[0]!.updateCells.range.endColumnIndex, 4)
  assert.equal(
    newRows.writes.at(-1)?.updateCells.rows[0]?.values[0]?.userEnteredValue?.boolValue,
    false,
  )
  const existing = buildTrackerPlan(jobs, ['999', id], profile, 0)
  assert.equal(existing.sort[0]!.sortRange.range.endColumnIndex, 25)
  const touched = existing.writes.flatMap(({ updateCells: { range } }) => {
    assert.equal(range.startRowIndex, 2)
    return Array.from(
      { length: range.endColumnIndex - range.startColumnIndex },
      (_, i) => i + range.startColumnIndex,
    )
  })
  assert.ok(touched.includes(17))
  assert.equal(
    touched.some((column) => [3, 4, 18, 19, 20, 21, 22, 24].includes(column)),
    false,
  )
  assert.throws(() => buildTrackerPlan(jobs, [id, id], profile, 0))
  assert.throws(() => buildTrackerPlan(jobs, ['', id], profile, 0))
  const untracked = refreshOpportunities([sample()], { [id]: { ...review, track: false } }, paths)
  assert.deepEqual(buildTrackerPlan(untracked, [], profile, 0), { writes: [], sort: [] })
})

void test('an intake uses an expiring token; concurrent submissions and archive retries are safe', async (t) => {
  skipRetryDelays(t)
  const intake = newIntake('local-owner', paths, 0)
  const token = intake.path.split('/').at(-1)!
  assert.throws(() => getIntake(token, paths, 300_000), /expired/)
  assert.equal(getIntake(token, paths, 100).saved, false)
  const results = await Promise.allSettled([
    receiveIntake(token, [sample()], paths, 100),
    receiveIntake(token, [sample()], paths, 100),
  ])
  assert.equal(results.filter((result) => result.status === 'fulfilled').length, 1)
  assert.deepEqual(readIntake(intake.batchId, paths), [sample()])
  await archiveIntake(intake.batchId, paths)
  await Promise.all([archiveIntake(intake.batchId, paths), archiveOpportunity(sample(), paths)])
  assert.equal(listScoutJobs(paths)[0]!.versions.length, 1)
  assert.deepEqual(await reviewArchivedBatch(intake.batchId, { [id]: review }, paths), {
    reviewedIds: [id],
  })
  await archiveOpportunity(sample('Changed listing. '.repeat(25)), paths)
  const current = listScoutJobs(paths)[0]!.versions.at(-1)
  await archiveIntake(intake.batchId, paths)
  assert.equal(listScoutJobs(paths)[0]!.versions.length, 2)
  assert.deepEqual(listScoutJobs(paths)[0]!.versions.at(-1), current)
  await assert.rejects(
    () => reviewArchivedBatch(intake.batchId, { [id]: review }, paths),
    /current posting/,
  )
})
