import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { jobApplierPaths, writeJson, writePrivate } from '../../src/job-applier/storage.js'
import {
  assessment,
  changeCitation,
  readReview,
  requestAssessment,
  pendingAssessments,
  completeAssessment,
} from '../../src/job-applier/assessment.js'
import { extractionContext, acceptExtraction } from '../../src/job-applier/requirements.js'
import { keepAssessment, lookForAssessment } from '../../src/job-applier/document-evidence.js'
import { DocumentContext } from '../../src/job-applier/outline.schemas.js'
import { importJobs } from '../../src/job-applier/tracker.js'
import { skipRetryDelays } from '../lib/fixtures/quick-retries.js'
import { freshDatabase } from '../lib/fixtures/synthetic.js'
import type { GoogleSheetsGateway } from '../../src/job-applier/google-sheets.js'

const ranked = { id: 'one', kind: 'responsibility', rank: 1 }
function workspace() {
  const paths = jobApplierPaths(mkdtempSync(join(tmpdir(), 'codex-assessment-')))
  const path = 'archive/42/post.html'
  writeJson(join(paths.opportunities, 'jobs.json'), {
    '42': {
      company: 'Employer',
      title: 'Product Lead',
      url: 'https://example.org/',
      versions: [{ path, saved: '2026-01-01' }],
    },
  })
  writePrivate(join(paths.opportunities, path), '<article>Lead two teams.</article>')
  return paths
}
void test('assessment requires an explicit request and verifies all quote spans and the exact review revision', async (t) => {
  const paths = workspace()
  const db = await freshDatabase()
  t.after(async () => {
    await db.destroy()
    rmSync(paths.root, { recursive: true, force: true })
  })
  await importJobs(db, paths)
  const key = { jobId: '42', document: 'letter' as const }
  const data = {
    ...key,
    text: '  I led two teams.\n',
    criteria: [{ text: 'Leadership', quote: 'Lead two teams.', group: 'core' as const }],
  }
  assert.equal(assessment(key, paths), null)
  const first = await requestAssessment(data, paths)
  const current = await requestAssessment(data, paths)
  assert.deepEqual(await pendingAssessments(db, paths), { requests: [key] })
  assert.equal(current.review.text, data.text)
  const findings = [
    {
      number: 1,
      status: 'covered' as const,
      reason: 'Direct evidence.',
      quotes: ['I led two teams.'],
    },
  ]
  const result = { ...key, revision: current.review.revision, findings }
  await assert.rejects(
    completeAssessment({ ...result, revision: first.review.revision }, paths),
    /replaced/,
  )
  await assert.rejects(completeAssessment({ ...result, findings: [] }, paths), /exactly/)
  await assert.rejects(
    completeAssessment({ ...result, findings: [{ ...findings[0]!, quotes: ['Invented'] }] }, paths),
    /exactly/,
  )
  await completeAssessment(result, paths)
  assert.equal(assessment(key, paths)?.pending, false)
  assert.deepEqual(await pendingAssessments(db, paths), { requests: [] })
})
void test('an extraction checks the archived hash before local deduplication', async (t) => {
  const paths = workspace()
  t.after(() => rmSync(paths.root, { recursive: true, force: true }))
  const rows: unknown[][] = [
    [
      'Requirement ID',
      'Requirement',
      'Category',
      'Job IDs',
      'Source quotes',
      'Source URLs',
      'Last seen',
    ],
  ]
  const gateway: GoogleSheetsGateway = {
    read: async () => rows,
    write: async (updates) => {
      for (const update of updates) rows.push(...update.values)
    },
  }
  const { sourceHash } = await extractionContext(gateway, '42', paths)
  const request = {
    jobId: '42',
    sourceHash,
    extraction: {
      requirements: [
        {
          text: 'Team leadership',
          quote: 'Lead two teams.',
          kind: 'responsibility' as const,
          importance: 'required' as const,
          priority: 'P1' as const,
        },
      ],
    },
  }
  await assert.rejects(
    acceptExtraction(gateway, { ...request, sourceHash: 'obsolete' }, paths),
    /changed/,
  )
  assert.equal((await acceptExtraction(gateway, request, paths)).count, 1)
  await acceptExtraction(gateway, request, paths)
  assert.equal(rows.length, 2)
})

void test('citation edits persist independently, are replay safe, and attach only to the requested document and requirement', async (t) => {
  skipRetryDelays(t)
  const paths = workspace()
  t.after(() => rmSync(paths.root, { recursive: true, force: true }))
  const criterion = { text: 'Leadership', quote: 'Lead two teams.', group: 'core' as const }
  const other = { ...criterion, text: 'Sales' }
  const text = 'I coached two PMs.\nA separate line.\nI led the team.'
  const key = { jobId: '42', document: 'eu' as const }
  const make = (quote: string) => ({ criterion, quote, start: text.indexOf(quote) })
  const first = make('I coached two PMs.')
  const second = make('I led the team.')
  const add = (citation: typeof first) =>
    changeCitation({ ...key, action: 'add', text, citation }, paths)
  await Promise.all([add(first), add(second), add(first)])
  assert.equal(readReview(key, paths).citations.length, 2)
  assert.equal(readReview({ ...key, document: 'us' }, paths).citations.length, 0)
  assert.equal(readReview({ ...key, document: 'letter' }, paths).citations.length, 0)
  assert.equal(readReview({ ...key, jobId: '43' }, paths).citations.length, 0)
  await assert.rejects(add({ ...first, quote: 'Fabricated' }), /exact passage/)
  const { review } = await requestAssessment({ ...key, text, criteria: [other, criterion] }, paths)
  assert.deepEqual(review.criteria[0].priorityQuotes, [])
  assert.deepEqual(review.criteria[1].priorityQuotes?.sort(), [first.quote, second.quote].sort())
  await changeCitation({ ...key, action: 'remove', citation: first }, paths)
  await changeCitation({ ...key, action: 'remove', citation: first }, paths)
  assert.deepEqual(readReview(key, paths).citations, [second])
  assert.equal(assessment(key, paths)?.criteria[1].priorityQuotes?.length, 2)
  const next = await requestAssessment(
    { ...key, text: 'A new line.\n' + text, criteria: [criterion] },
    paths,
  )
  assert.deepEqual(next.review.criteria[0].priorityQuotes, [second.quote])
  const changed = await requestAssessment(
    { ...key, text: first.quote, criteria: [criterion] },
    paths,
  )
  assert.deepEqual(changed.review.criteria[0].priorityQuotes, [])
  const ambiguous = await requestAssessment(
    { ...key, text: second.quote + ' ' + second.quote, criteria: [criterion] },
    paths,
  )
  assert.deepEqual(ambiguous.review.criteria[0].priorityQuotes, [])
})

void test('a run saves its assessment only over the one it saw, and keeps what the person marked', async (t) => {
  const paths = workspace()
  const db = await freshDatabase()
  t.after(async () => {
    await db.destroy()
    rmSync(paths.root, { recursive: true, force: true })
  })
  await importJobs(db, paths)
  const key = { jobId: '42', document: 'eu' as const }
  const requirement = { text: 'Leadership', quote: 'Lead two teams.', importance: 'required' }
  const criterion = { text: 'Leadership', quote: 'Lead two teams.', group: 'core' as const }
  const data = DocumentContext.parse({
    ...{ id: '42', region: 'EU', document: 'resume', version: 'v', contextHash: 'c', name: '' },
    ...{ sourceHash: '', company: '', title: '', description: '', profileFacts: [], notes: '' },
    ...{ companyInfo: '', sections: [], years: '', source: '', editable: [], lines: [] },
    ...{ resume: 'I led two teams.', requirements: [{ ...requirement, ...ranked }] },
  })
  const findings = [
    { number: 1, status: 'covered' as const, reason: 'Said.', quotes: [data.resume] },
  ]
  const older = { ...key, text: 'An older text.', criteria: [criterion] }
  const citation = { criterion, quote: 'two teams', start: 6 }
  await changeCitation({ ...key, action: 'add', text: data.resume, citation }, paths)

  // One for an older text that nobody answers gives way. One that is being answered does not.
  await requestAssessment(older, paths)
  const first = await lookForAssessment(db, data, paths)
  await keepAssessment(db, first.review!, findings, first.seen, paths)
  assert.deepEqual(assessment(key, paths)?.findings, findings)
  assert.deepEqual(assessment(key, paths)?.criteria[0].priorityQuotes, ['two teams'])
  assert.deepEqual(readReview(key, paths).citations, [citation])
  const { review: pending } = await requestAssessment(older, paths, 'background')
  const second = await lookForAssessment(db, data, paths)
  await keepAssessment(db, second.review!, findings, second.seen, paths)
  assert.equal(assessment(key, paths)?.revision, pending.revision)
  // Its answer came after the run looked, so it is the newer one.
  const answer = [{ number: 1, status: 'missing' as const, reason: 'Not said.', quotes: [] }]
  await completeAssessment({ ...key, revision: pending.revision, findings: answer }, paths)
  await keepAssessment(db, second.review!, findings, second.seen, paths)
  assert.equal(assessment(key, paths)?.revision, pending.revision)

  // Once they approve the text, what was said of it counts, and not a check of an older one.
  const { review: late } = await requestAssessment(older, paths, 'background')
  await keepAssessment(db, second.review!, findings, undefined, paths)
  assert.deepEqual(assessment(key, paths)?.findings, findings)
  const answered = { ...key, revision: late.revision, findings: answer }
  await assert.rejects(completeAssessment(answered, paths), /replaced/)
  // One of the same text that they asked for since is newer.
  const same = { ...older, text: data.resume }
  const { review: asked } = await requestAssessment(same, paths, 'background')
  await keepAssessment(db, second.review!, findings, undefined, paths)
  assert.equal(assessment(key, paths)?.revision, asked.revision)
})

void test('a multi-line letter selection can be priority evidence without forcing a covered score', async (t) => {
  const paths = workspace()
  const db = await freshDatabase()
  t.after(async () => {
    await db.destroy()
    rmSync(paths.root, { recursive: true, force: true })
  })
  await importJobs(db, paths)
  const key = { jobId: '42', document: 'letter' as const }
  const criterion = { text: 'Leadership', quote: 'Lead two teams.', group: 'core' as const }
  const text = 'I mentored one PM.\nI supported hiring.'
  const citation = { criterion, quote: text, start: 0 }
  await changeCitation({ ...key, action: 'add', text, citation }, paths)
  const { review } = await requestAssessment({ ...key, text, criteria: [criterion] }, paths)
  assert.deepEqual(review.criteria[0].priorityQuotes, [text])
  const { review: done } = await completeAssessment(
    {
      ...key,
      revision: review.revision,
      findings: [
        { number: 1, status: 'partial', reason: 'No evidence for two teams.', quotes: [text] },
      ],
    },
    paths,
  )
  assert.equal(done.findings[0].status, 'partial')
  assert.deepEqual(readReview(key, paths).citations, [citation])
})
