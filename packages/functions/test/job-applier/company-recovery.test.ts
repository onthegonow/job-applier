import assert from 'node:assert/strict'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { companyIdFor } from '../../src/job-applier/companies.js'
import { writeJson } from '../../src/job-applier/storage.js'
import { importJobs } from '../../src/job-applier/tracker.js'
import { liveApp, until } from '../lib/fixtures/live-app.js'

// The test server refuses every network call, so an employer with a website cannot be read.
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
  const app = await liveApp()
  t.after(app.close)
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
    // Skips the hour between the two rounds of attempts.
    async endLookup(runId: string) {
      const step = await until('the hour of waiting', async () =>
        (await runs.getRunSteps(runId)).find(
          (s) => s.stepName.startsWith('Give the website') && s.status === 'scheduled',
        ),
      )
      await app.kill()
      const long = new Date(Date.now() - 2 * 3600_000).toISOString()
      const database = db as unknown as import('kysely').Kysely<
        Record<string, Record<string, unknown>>
      >
      await database
        .updateTable('workflowStepHistory')
        .set({ scheduledAt: long, createdAt: long })
        .where('workflowStepId', '=', step.stepId)
        .execute()
      await database
        .updateTable('workflowStep')
        .set({ updatedAt: long })
        .where('workflowStepId', '=', step.stepId)
        .execute()
      await app.start()
      return until('the lookup to end', async () => {
        const run = await runs.getRun(runId)
        return run?.status !== 'running' && run
      })
    },
  }
}

void test('one failed employer shows as failed, stops nobody else and is not tried for ever', async (t) => {
  const f = await setup(t)
  await f.owe(failing, 'a')
  await f.owe(quiet, 'b')
  await f.start()
  await f.indexed(1)
  await until('the other employer', async () => (await f.lookups(quiet))[0]?.status === 'completed')
  const [lookup] = await f.lookups(failing)
  assert.equal(lookup.status, 'running')
  assert.deepEqual(await f.due(), [failing])
  assert.equal((await f.endLookup(lookup.id)).status, 'failed')
  assert.deepEqual(await f.due(), [])
  for (let launch = 3; launch < 6; launch++) {
    await f.start()
    await f.indexed(launch)
  }
  assert.equal((await f.lookups()).length, 2)
})

void test('a crash between the submission and the workflow start is finished at the next launch', async (t) => {
  const f = await setup(t)
  f.receipt('2')
  const doomed = await f.start('researchCompany').catch(() => undefined)
  await until('the crash', async () => !doomed || doomed.exited() === 'SIGKILL')
  assert.deepEqual(await f.due(), [quiet])
  assert.deepEqual(await f.lookups(), [])
  await f.start()
  await until('the lookup', async () => (await f.lookups(quiet))[0]?.status === 'completed')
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
  await f.start()
  const [lookup] = await until('the lookup', async () => {
    const found = await f.lookups(failing)
    return found.length > 0 && found
  })
  await f.kill()
  const database = f.db as unknown as import('kysely').Kysely<
    Record<string, Record<string, unknown>>
  >
  await database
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
  const steps = async () => {
    const [lookup] = await f.lookups(failing)
    return lookup ? f.runs.getRunSteps(lookup.id) : []
  }
  for (let attempt = 1; attempt <= 3; attempt++) {
    const doomed = await f.start('website').catch(() => undefined)
    await until('crash ' + attempt, async () => !doomed || doomed.exited() === 'SIGKILL')
  }
  await f.start()
  await until('the failed run', async () => (await f.lookups(failing))[0]?.status === 'failed')
  assert.match(JSON.stringify(await steps()), /WorkflowStepLeaseExpiredError/)
  // The workflow's own catch never ran, so the row still looks queued until the next check.
  assert.deepEqual(await f.due(), [failing])
  await f.start()
  await until('the settled row', async () => (await f.due()).length === 0)
  assert.equal((await f.lookups()).length, 1)
})
