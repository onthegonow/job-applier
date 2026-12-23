import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  analyzeJobRequirements,
  getReviewedRequirements,
  requirementExtractor,
} from '../../src/job-applier/requirements.js'
import {
  googleSheetsGateway,
  type GoogleSheetsGateway,
} from '../../src/job-applier/google-sheets.js'
import { jobApplierPaths, writeJson, writePrivate } from '../../src/job-applier/storage.js'

function syntheticSheets() {
  const values: unknown[][] = [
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
  const selected: unknown[][] = [
    ['LinkedIn ID', '', '', '', '', '', '', 'Start application'],
    ['42', '', '', '', '', '', '', true],
    ['43', '', '', '', '', '', '', true],
    ['44', '', '', '', '', '', '', false],
  ]
  const gateway: GoogleSheetsGateway = {
    read: async (range) => structuredClone(range.includes('Opportunities') ? selected : values),
    write: async (updates) => {
      for (const update of updates) {
        const row = Number(update.range.match(/!A(\d+)/)?.[1])
        values[row - 1] = update.values[0]!
      }
    },
  }
  return { gateway, values, selected }
}

function syntheticJobs() {
  const root = mkdtempSync(join(tmpdir(), 'job-requirements-'))
  const paths = jobApplierPaths(root)
  const jobs = Object.fromEntries(
    ['42', '43', '44'].map((id) => [
      id,
      {
        company: 'Fixture',
        title: 'Engineer',
        url: 'https://www.linkedin.com/jobs/view/' + id + '/',
        versions: [{ path: 'archive/' + id + '/job.html', saved: '2026-10-25' }],
      },
    ]),
  )
  writeJson(join(paths.opportunities, 'jobs.json'), jobs)
  for (const [id, quote] of [
    ['42', 'Led 2 squads.'],
    ['43', 'Managed 2 delivery teams.'],
    ['44', 'Led 3 squads.'],
  ]) {
    writePrivate(
      join(paths.opportunities, 'archive', id!, 'job.html'),
      '<article><ul><li>' + quote + '</li></ul></article>',
    )
  }
  return { root, paths }
}

void test('reads strictly selected postings, reuses equivalent requirements and retains exact job-specific evidence', async (t) => {
  const { root, paths } = syntheticJobs()
  t.after(() => rmSync(root, { force: true, recursive: true }))
  const { gateway, values } = syntheticSheets()
  assert.equal(
    (await analyzeJobRequirements(gateway, '42', undefined, paths)).status,
    'needs-configuration',
  )
  assert.equal(values.length, 1)
  let calls = 0
  const extractor = {
    model: 'test',
    extract: async (posting: string, catalog: { id: string }[]) => {
      calls++
      return {
        requirements: [
          {
            text: catalog.length ? 'Managed 2 delivery teams' : 'Led 2 squads',
            quote: posting.trim(),
            existingId: catalog[0]?.id,
            kind: 'qualification',
            importance: 'required',
          },
        ],
      }
    },
  }
  await assert.rejects(
    () => analyzeJobRequirements(gateway, '44', extractor, paths),
    /Check Start application/,
  )
  await analyzeJobRequirements(gateway, '42', extractor, paths)
  await analyzeJobRequirements(gateway, '42', extractor, paths)
  await analyzeJobRequirements(gateway, '43', extractor, paths)
  assert.equal(calls, 2)
  assert.equal(values.length, 2)
  const first = await getReviewedRequirements(gateway, '42', paths)
  const second = await getReviewedRequirements(gateway, '43', paths)
  assert.equal(first.requirements[0]?.id, second.requirements[0]?.id)
  assert.equal(first.requirements[0]?.quote, 'Led 2 squads.')
  assert.equal(second.requirements[0]?.quote, 'Managed 2 delivery teams.')
  writePrivate(
    join(paths.opportunities, 'archive/42/job.html'),
    '<article>Changed requirement.</article>',
  )
  assert.equal((await getReviewedRequirements(gateway, '42', paths)).status, 'stale')
})

void test('fabricated evidence and wrong headers produce zero writes', async (t) => {
  const { root, paths } = syntheticJobs()
  t.after(() => rmSync(root, { force: true, recursive: true }))
  const { gateway, values } = syntheticSheets()
  const extractor = {
    model: 'test',
    extract: async () => ({
      requirements: [
        {
          text: 'Lead teams',
          quote: 'An invented quote.',
          importance: 'required',
          kind: 'qualification',
        },
      ],
    }),
  }
  await assert.rejects(
    () => analyzeJobRequirements(gateway, '42', extractor, paths),
    /absent from the posting/,
  )
  assert.equal(values.length, 1)
  values[0]![0] = 'Incorrect header'
  await assert.rejects(
    () => analyzeJobRequirements(gateway, '42', extractor, paths),
    /seven Job Requirements columns/,
  )
})

void test('uses fixed Google endpoints and raw Sheets values, and sends only posting and catalog to model', async () => {
  const requests: { url: string; init?: RequestInit }[] = []
  const mock = (async (url: string, init?: RequestInit) => {
    requests.push({ url, init })
    return Response.json(
      url.includes('googleapis')
        ? { values: [['x']] }
        : {
            choices: [{ message: { content: JSON.stringify({ requirements: [] }) } }],
          },
    )
  }) as typeof fetch
  const gateway = googleSheetsGateway('synthetic-token', 'synthetic-sheet-id', mock)
  await gateway.read("'Job Requirements'!A1:G")
  await gateway.write([{ range: "'Job Requirements'!B2", values: [['=raw']] }])
  const extract = requirementExtractor('http://127.0.0.1:11434/v1', 'fake-model', undefined, mock)
  await extract.extract('Fictitious job', [{ id: 'id-1', text: 'wording', normalized: 'not sent' }])
  assert.match(
    requests[0]!.url,
    /^https:\/\/sheets\.googleapis\.com\/v4\/spreadsheets\/synthetic-sheet-id/,
  )
  assert.equal(JSON.parse(requests[1]!.init!.body as string).valueInputOption, 'RAW')
  assert.equal(requests[2]!.url, 'http://127.0.0.1:11434/v1/chat/completions')
  const prompt = JSON.parse(JSON.parse(requests[2]!.init!.body as string).messages[1].content)
  assert.deepEqual(prompt, {
    posting: 'Fictitious job',
    catalog: [{ id: 'id-1', text: 'wording' }],
  })
  assert.throws(() => requirementExtractor('http://evil.example', 'model'), /HTTPS endpoint/)
})

void test('rank is job-specific, survives reopening, preserves shared evidence and rejects stale reorders', async (t) => {
  const { root, paths } = syntheticJobs()
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const { gateway } = syntheticSheets()
  const { editorRequirements, rankRequirements } =
    await import('../../src/job-applier/requirements.js')
  for (const jobId of ['42', '43'])
    writePrivate(
      join(paths.opportunities, 'archive', jobId, 'job.html'),
      '<article><h2>Qualifications</h2><ul><li>Own delivery.</li><li>Must manage two PMs.</li></ul></article>',
    )
  const offline = await editorRequirements(gateway, '42', paths)
  assert.equal(offline.requirements[0].text, 'Must manage two PMs.')
  const order = offline.requirements.map((r) => r.id)
  const first = {
    jobId: '42',
    sourceHash: offline.sourceHash,
    previous: order,
    order: order.slice().reverse(),
  }
  const updated = await rankRequirements(gateway, first, paths)
  assert.equal(updated.requirements[0].text, 'Own delivery.')
  await rankRequirements(gateway, first, paths)
  await assert.rejects(
    rankRequirements(gateway, { ...first, previous: order, order }, paths),
    /another editor/,
  )
  await assert.rejects(
    rankRequirements(gateway, { ...first, order: [order[0], order[0]] }, paths),
    /changed/,
  )
  for (const id of ['42', '43']) {
    await analyzeJobRequirements(
      gateway,
      id,
      {
        model: 'fixture',
        extract: async () => ({
          requirements: offline.requirements.map((r) => ({ ...r, existingId: null })),
        }),
      },
      paths,
    )
  }
  assert.deepEqual(
    (await getReviewedRequirements(gateway, '42', paths)).requirements.map((r) => r.id),
    first.order,
  )
  assert.deepEqual(
    (await getReviewedRequirements(gateway, '43', paths)).requirements.map((r) => r.id),
    order,
  )
  assert.deepEqual(
    (await getReviewedRequirements(gateway, '42', paths)).requirements.map((r) => r.rank),
    [1, 2],
  )
  await assert.rejects(rankRequirements(gateway, { ...first, sourceHash: 'bad' }, paths), /changed/)
})
