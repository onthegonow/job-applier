import assert from 'node:assert/strict'
import dns from 'node:dns'
import { syncBuiltinESMExports } from 'node:module'
import { join } from 'node:path'
import { after, test, type TestContext } from 'node:test'
import { addProspects, readProspects } from '../../src/health-outreach/prospects.js'
import { companyIdFor } from '../../src/job-applier/companies.js'
import { hasEnded } from '../../src/lib/start-once.js'
import { setProviderForTests } from '../../src/providers/registry.js'
import { writeJson } from '../../src/job-applier/storage.js'
import { importJobs } from '../../src/job-applier/tracker.js'
import { likelyClinic } from '../lib/fixtures/areas/health.js'
import { localApp, until } from '../lib/fixtures/local-app.js'

// No name can be looked up, so an employer with a website cannot be read.
const { lookup } = dns.promises
const lookedUp: string[] = []
Object.assign(dns.promises, {
  lookup: async (host: string) => {
    lookedUp.push(host)
    throw new Error('Synthetic: no network')
  },
})
syncBuiltinESMExports()
after(() => {
  Object.assign(dns.promises, { lookup })
  syncBuiltinESMExports()
})

const failing = companyIdFor('Failing')
const quiet = companyIdFor('Quiet')
const job = (company: string) => ({
  company,
  title: 'Product Manager',
  url: 'https://www.linkedin.com/jobs/view/1/',
  review: { market: 'Berlin' },
  versions: [],
})

async function setup(t: TestContext) {
  lookedUp.length = 0
  const app = await localApp(t)
  const { paths, db, runs } = app
  writeJson(join(paths.opportunities, 'jobs.json'), { '1': job('Failing'), '2': job('Quiet') })
  writeJson(join(paths.local, 'company-sites.json'), {
    failing: { website: 'https://failing.example.org' },
  })
  await importJobs(db, paths)
  const lookups = async (companyId?: string) =>
    (await runs.listRuns({ workflowName: 'researchCompany' })).filter(
      (run) => !companyId || (run.input as { companyId: string }).companyId === companyId,
    )
  return {
    ...app,
    lookups,
    ended: (companyId: string, status: string) =>
      until(`the ${status} lookup`, async () => (await lookups(companyId))[0]?.status === status),
    due: async () =>
      (
        await db
          .selectFrom('jobApplierCompanies')
          .select('companyId')
          .where('researchDue', 'is not', null)
          .execute()
      ).map((row) => row.companyId),
    receipt: (id: string) =>
      writeJson(join(paths.local, 'applications', id, 'target.json'), {
        submitted: { confirmed: '2026-12-01T10:00:00Z' },
      }),
    // What a due record from the old version looks like.
    owe: (companyId: string, key: string) =>
      db
        .updateTable('jobApplierCompanies')
        .set({ researchKey: key.repeat(64), researchDue: 1 })
        .where('companyId', '=', companyId)
        .execute(),
    indexed: (count: number) =>
      until(count + ' indexing runs', async () => {
        const all = await runs.listRuns({ workflowName: 'reconcileApplications' })
        return all.length >= count && all.every((run) => run.status === 'completed')
      }),
  }
}

void test('one failed employer shows as failed, stops nobody else and is not tried for ever', async (t) => {
  const f = await setup(t)
  await f.owe(failing, 'a')
  await f.owe(quiet, 'b')
  await f.start('1h')
  await f.ended(quiet, 'completed')
  const [lookup] = await f.lookups(failing)
  await until('the hour of waiting', async () =>
    (await f.runs.getRunSteps(lookup.id)).some(
      (step) => step.stepName.startsWith('Give the website') && step.status === 'scheduled',
    ),
  )
  assert.equal(lookup.status, 'running')
  assert.deepEqual(await f.due(), [failing])
  const tries = lookedUp.length
  assert.ok(tries > 0)
  // The hour passes, across a restart.
  await f.start()
  await f.ended(failing, 'failed')
  assert.ok(lookedUp.length > tries, 'the website is read again after the hour')
  assert.deepEqual(await f.due(), [])
  for (let launch = 3; launch < 5; launch++) {
    await f.start()
    await f.indexed(launch)
  }
  assert.equal((await f.lookups()).length, 2)
})

void test('a crash between the submission and the workflow start is finished at the next launch', async (t) => {
  const f = await setup(t)
  f.receipt('2')
  const died = f.dieStarting('researchCompany')
  await f.start()
  await died
  assert.deepEqual(await f.due(), [quiet])
  assert.deepEqual(await f.lookups(), [])
  await f.lapse()
  await f.start()
  await f.ended(quiet, 'completed')
  assert.deepEqual(await f.due(), [])
  assert.equal((await f.lookups()).length, 1)
})

void test('captures and receipts saved while the app is off are indexed at launch', async (t) => {
  const f = await setup(t)
  writeJson(join(f.paths.opportunities, 'jobs.json'), {
    '1': job('Failing'),
    '2': job('Quiet'),
    '3': job('New'),
  })
  f.receipt('3')
  await f.start()
  await until('the new employer', async () => (await f.lookups())[0]?.status === 'completed')
  const rows = await f.db
    .selectFrom('jobApplierApplications')
    .select(['jobId', 'dataJson'])
    .where('jobId', '=', '3')
    .execute()
  assert.equal(JSON.parse(rows[0].dataJson).applied, '2026-12-01')
})

void test('a cancelled lookup is not started again and stops looking queued', async (t) => {
  const f = await setup(t)
  await f.owe(failing, 'c')
  await f.start('1h')
  const [lookup] = await until('the lookup', async () => {
    const found = await f.lookups(failing)
    return found.length > 0 && found
  })
  await f.crash()
  await f.db
    .updateTable('workflowRuns')
    .set({ status: 'cancelled' })
    .where('workflowRunId', '=', lookup.id)
    .execute()
  await f.start()
  await until('the settled row', async () => (await f.due()).length === 0)
  assert.equal((await f.lookups()).length, 1)
})

void test('a lookup that kills the app each time ends as failed and is settled, not repeated', async (t) => {
  const f = await setup(t)
  await f.owe(failing, 'd')
  for (let attempt = 1; attempt <= 3; attempt++) {
    const died = f.dieAt('readCompanyWebsite', 'before')
    await f.start()
    await died
    await f.lapse()
  }
  await f.start('1h')
  await f.ended(failing, 'failed')
  const [lookup] = await f.lookups(failing)
  assert.match(JSON.stringify(await f.runs.getRunSteps(lookup.id)), /WorkflowStepLeaseExpiredError/)
  // The workflow's own catch never ran, so the next check at launch settles the row.
  await f.start()
  await until('the settled row', async () => (await f.due()).length === 0)
  assert.equal((await f.lookups()).length, 1)
  assert.deepEqual(lookedUp, [])
})

void test('a lookup that a person asks for fails at once, may be tried again, and makes no job of a clinic', async (t) => {
  const f = await setup(t)
  const domain = 'skin.example'
  await addProspects(f.db, { clinics: [likelyClinic] })
  await f.start('1h')
  await f.launched()
  const jobs = async () => {
    const { jobs } = await f.post('/editor/tracker', {})
    return jobs.map((job: { id: string; companyInfo: string }) => [job.id, job.companyInfo])
  }
  assert.deepEqual(await jobs(), [
    ['1', 'none'],
    ['2', 'none'],
  ])
  const press = (of: object) => f.post('/editor/company/look-up', of)
  // Two presses at once are one lookup, and the hour of waiting is left out.
  const [first, second] = await Promise.all([press({ domain }), press({ domain })])
  assert.deepEqual([first.companyId, second.companyId], [second.companyId, first.companyId])
  const { companyId } = first
  const info = async () => (await readProspects(f.db, domain))[0].companyInfo
  await until('the failed lookup', async () => (await info()) === 'failed')
  assert.deepEqual(
    (await f.lookups(companyId)).map((run) => run.status),
    ['failed'],
  )
  await press({ domain })
  await until('another lookup', async () => (await f.lookups(companyId)).length === 2)
  await until('its end', async () => (await info()) === 'failed')

  // The same for the employer of a job.
  await press({ companyId: failing })
  await until('the failed employer', async () => (await jobs())[0][1] === 'failed')
  assert.deepEqual(await jobs(), [
    ['1', 'failed'],
    ['2', 'none'],
  ])

  // For one without a website the assistant is asked, and its word alone is not kept.
  const asked: string[] = []
  const names = (website: string | null) => {
    setProviderForTests({
      id: 'synthetic',
      status: async () => {
        throw Error('not used')
      },
      start: async ({ prompt }) => void asked.push(prompt),
      check: async () => ({ state: 'ready' }),
      collect: async (taskId, schema) => ({
        ok: true,
        remarks: [],
        value: schema.parse({ website }),
        run: {
          ...{ taskId, provider: 'synthetic', model: null },
          ...{ startedAt: 0, durationMs: 0, error: null },
        },
      }),
      clear: async () => {},
    })
  }
  t.after(() => setProviderForTests(null))
  const site = async () =>
    f.db
      .selectFrom('jobApplierCompanies')
      .select(['website', 'researchedAt'])
      .where('companyId', '=', quiet)
      .executeTakeFirstOrThrow()
  const ends = async (count: number) => {
    await press({ companyId: quiet })
    await until('the end of lookup ' + count, async () => {
      const all = await f.lookups(quiet)
      return all.length === count && all.every(({ status }) => hasEnded(status))
    })
    assert.deepEqual(await site(), { website: null, researchedAt: null })
    assert.equal((await jobs())[1][1], 'failed')
  }
  names(null)
  await ends(1)
  assert.match(asked[0], /"name":"Quiet".*"title":"Product Manager"/)
  lookedUp.length = 0
  names('https://quiet.example.org/about')
  await ends(2)
  assert.ok(lookedUp.includes('quiet.example.org'), 'its page is opened first')
  // What is there is not fetched again.
  await f.db
    .updateTable('jobApplierCompanies')
    .set({ researchedAt: '2026-12-01T10:00:00Z' })
    .where('companyId', '=', companyId)
    .execute()
  assert.equal((await press({ domain })).lookup, 'done')
  assert.equal((await f.lookups(companyId)).length, 2)
})
