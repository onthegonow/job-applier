import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  analyzeJobRequirements,
  getReviewedRequirements,
  requirementExtractor,
  rankingRole,
} from '../../src/job-applier/requirements.js'
import {
  googleSheetsGateway,
  type GoogleSheetsGateway,
} from '../../src/job-applier/google-sheets.js'
import {
  loadCatalog,
  jobApplierPaths,
  writeJson,
  writePrivate,
} from '../../src/job-applier/storage.js'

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
  assert.doesNotMatch(String(requests[2]!.init!.body), /rankingExample|single demonstration/)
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
  assert.equal(offline.requirements[0].text, 'Own delivery.')
  const order = offline.requirements.map((r) => r.id)
  const first = {
    jobId: '42',
    sourceHash: offline.sourceHash,
    previous: order,
    order: order.slice().reverse(),
  }
  const updated = await rankRequirements(gateway, first, paths)
  assert.equal(updated.requirements[0].text, 'Must manage two PMs.')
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

const nurse = {
  roles: ['Registered Nurse', 'Nurse Educator'],
  targets: ['Registered Nurse', 'Nurse Educator'].map((name) => ({ name, titles: [name] })),
  industries: [],
  locations: [],
  workplaces: [],
  keywords: ['Intensive care'],
  exclude: [],
  queries: [],
}

void test('offline extraction puts what names the job or a saved keyword first', async (t) => {
  const { root, paths } = syntheticJobs()
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const { gateway } = syntheticSheets()
  const { editorRequirements } = await import('../../src/job-applier/requirements.js')
  const jobs = loadCatalog(paths)
  jobs['42'].title = 'Senior Registered Nurse'
  writeJson(join(paths.opportunities, 'jobs.json'), jobs)
  writePrivate(
    join(paths.opportunities, 'archive', '42', 'job.html'),
    '<article><h2>Qualifications</h2><ul><li>Must have five years of experience.</li><li>Active nurse licence.</li><li>Worked in intensive care.</li></ul></article>',
  )
  const order = async (search?: typeof nurse) =>
    (await editorRequirements(gateway, '42', paths, search)).requirements.map((r) =>
      r.text.split(' ').at(-1),
    )
  assert.deepEqual(await order(nurse), ['licence.', 'care.', 'experience.'])
  assert.deepEqual(await order(), ['licence.', 'experience.', 'care.'])
})

void test('the first manual ordering supplies one private example to both extraction paths', async (t) => {
  const { root, paths } = syntheticJobs()
  const other = syntheticJobs()
  t.after(() => {
    for (const dir of [root, other.root]) rmSync(dir, { recursive: true, force: true })
  })
  const { gateway } = syntheticSheets()
  const { editorRequirements, rankRequirements, extractionContext } =
    await import('../../src/job-applier/requirements.js')
  for (const job of ['42', '44'])
    writePrivate(
      join(paths.opportunities, 'archive', job, 'job.html'),
      '<article><h2>Qualifications</h2><ul><li>Own the roadmap.</li><li>Build clinical workflows.</li><li>Write clearly.</li></ul></article>',
    )
  async function reverse(jobId: string) {
    const view = await editorRequirements(gateway, jobId, paths)
    const previous = view.requirements.map((r) => r.id)
    return rankRequirements(
      gateway,
      { jobId, sourceHash: view.sourceHash, previous, order: previous.slice().reverse() },
      paths,
    )
  }
  const example = async () => (await extractionContext(gateway, '43', paths)).rankingExample
  assert.equal(await example(), undefined)
  const initial = await reverse('42')
  assert.deepEqual(
    (await example())?.orderedRequirements,
    initial.requirements.map((r) => r.quote),
  )
  assert.equal((await extractionContext(gateway, '42', paths)).rankingExample, undefined)
  const refined = await reverse('42')
  await reverse('44')
  const expected = {
    title: 'Engineer',
    orderedRequirements: refined.requirements.map((r) => r.quote),
  }
  assert.deepEqual(await example(), expected)
  assert.equal((await extractionContext(gateway, '43', other.paths)).rankingExample, undefined)
  let sent
  const model = requirementExtractor('http://127.0.0.1:11434/v1', 'fake', undefined, (async (
    _,
    init,
  ) => {
    sent = JSON.parse(JSON.parse(String(init?.body)).messages[1].content).rankingExample
    return Response.json({
      choices: [
        {
          message: {
            content: JSON.stringify({
              requirements: [
                {
                  text: 'Managed 2 delivery teams.',
                  quote: 'Managed 2 delivery teams.',
                  importance: 'required',
                  kind: 'qualification',
                },
              ],
            }),
          },
        },
      ],
    })
  }) as typeof fetch)
  await analyzeJobRequirements(gateway, '43', model, paths)
  assert.deepEqual(sent, expected)
})

void test('ranking examples follow the person’s role types and stay apart by level', async (t) => {
  const role = (title: string) => rankingRole(title, nurse.targets)
  assert.equal(role('Sr. Registered Nurse, ICU'), role('Registered Nurse (Senior) – Nights'))
  const titles = [
    'Registered Nurse',
    'Senior Registered Nurse',
    'Registered Nurse Manager',
    'Registered Nurse Intern',
    'Nurse Educator',
    'Electrician',
    'Sales Manager',
  ]
  assert.equal(new Set(titles.map(role)).size, titles.length)
  assert.equal(role('Manager, Sales'), role('Sales Manager'))
  assert.notEqual(role('Regional Sales Manager'), role('Sales Manager'))

  const { root, paths } = syntheticJobs()
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const { gateway } = syntheticSheets()
  const { editorRequirements, rankRequirements, extractionContext } =
    await import('../../src/job-applier/requirements.js')
  const jobs = loadCatalog(paths)
  jobs['42'].title = 'Registered Nurse'
  jobs['43'].title = 'Registered Nurse, Nights'
  jobs['44'].title = 'Registered Nurse Manager'
  writeJson(join(paths.opportunities, 'jobs.json'), jobs)
  writePrivate(
    join(paths.opportunities, 'archive', '42', 'job.html'),
    '<article><h2>Qualifications</h2><ul><li>Chart care.</li><li>Write clearly.</li></ul></article>',
  )
  const view = await editorRequirements(gateway, '42', paths, nurse)
  const previous = view.requirements.map((r) => r.id)
  const order = previous.slice().reverse()
  const { sourceHash } = view
  await rankRequirements(gateway, { jobId: '42', sourceHash, previous, order }, paths, nurse)
  const example = async (id: string) =>
    (await extractionContext(gateway, id, paths, nurse)).rankingExample?.title
  assert.equal(await example('43'), 'Registered Nurse')
  assert.equal(await example('44'), undefined)
  assert.doesNotMatch(
    JSON.stringify(await extractionContext(gateway, '44', paths, nurse)),
    /rankingExample|single demonstration/,
  )
})
