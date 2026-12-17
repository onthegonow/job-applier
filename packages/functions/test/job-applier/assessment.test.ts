import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { jobApplierPaths, writeJson, writePrivate } from '../../src/job-applier/storage.js'
import {
  assessment,
  requestAssessment,
  pendingAssessments,
  completeAssessment,
} from '../../src/job-applier/assessment.js'
import { extractionContext, acceptExtraction } from '../../src/job-applier/requirements.js'
import type { GoogleSheetsGateway } from '../../src/job-applier/google-sheets.js'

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
  t.after(() => rmSync(paths.root, { recursive: true, force: true }))
  const key = { jobId: '42', document: 'letter' as const }
  const data = {
    ...key,
    text: '  I led two teams.\n',
    criteria: [{ text: 'Leadership', quote: 'Lead two teams.', group: 'core' as const }],
  }
  assert.equal(assessment(key, paths), null)
  const first = await requestAssessment(data, paths)
  const current = await requestAssessment(data, paths)
  assert.deepEqual(pendingAssessments(paths), { requests: [key] })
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
  assert.deepEqual(pendingAssessments(paths), { requests: [] })
})
void test('Codex extraction checks selected job and archived hash before local deduplication', async (t) => {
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
    checkedJobId: '42',
    sourceHash,
    extraction: {
      requirements: [
        {
          text: 'Team leadership',
          quote: 'Lead two teams.',
          kind: 'responsibility' as const,
          importance: 'required' as const,
        },
      ],
    },
  }
  await assert.rejects(
    acceptExtraction(gateway, { ...request, checkedJobId: '43' }, paths),
    /Recheck/,
  )
  await assert.rejects(
    acceptExtraction(gateway, { ...request, sourceHash: 'obsolete' }, paths),
    /Recheck/,
  )
  assert.equal((await acceptExtraction(gateway, request, paths)).count, 1)
  await acceptExtraction(gateway, request, paths)
  assert.equal(rows.length, 2)
})
