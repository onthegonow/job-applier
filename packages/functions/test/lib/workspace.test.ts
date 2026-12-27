// The filled tracker, read back through the app's own readers: a row of a shape they cannot read
// fails here, once for every area.
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { InMemoryWorkflowService } from '@pikku/core/services/in-memory-workflow'
import { readInterview } from '../../src/interviews/interview-view.js'
import { listSubmissionQuestionTable } from '../../src/job-applier/forms.js'
import { localSheetStore } from '../../src/job-applier/local-sheet-store.js'
import { queue } from '../../src/job-applier/outreach.js'
import { jobApplierPaths } from '../../src/job-applier/storage.js'
import { readTracker } from '../../src/job-applier/tracker.js'
import { taskQueue } from '../../src/providers/task-queue.js'
import { jobIds } from './fixtures/areas/applications.js'
import { formFields } from './fixtures/areas/forms.js'
import { workspace } from './fixtures/workspace.js'

async function filled(t: TestContext) {
  const db = await workspace(t)
  const paths = jobApplierPaths(mkdtempSync(join(tmpdir(), 'workspace-')))
  t.after(() => rmSync(paths.root, { recursive: true, force: true }))
  return { db, paths, store: localSheetStore(db, undefined, paths) }
}
const tally = (values: string[]) =>
  Object.fromEntries(
    [...new Set(values)].sort().map((value) => [value, values.filter((v) => v === value).length]),
  )

void test('the tracker reads every application, whatever is missing from it', async (t) => {
  const { db, store, paths } = await filled(t)
  const { jobs } = await readTracker(db, store, paths)
  assert.deepEqual(tally(jobs.map((job) => job.status)), {
    Applied: 1,
    Closed: 1,
    'In review': 14,
    'Interview Complete': 1,
    Untracked: 1,
  })
  assert.equal(new Set(jobs.map((job) => job.companyId)).size, 13)
  const of = (id: string) => jobs.find((job) => job.id === id)!
  // Without a review the score is an estimate, and it says so.
  assert.equal(of(jobIds.noScore).preliminary, of(jobIds.noScore).score !== null)
  assert.equal(of(jobIds.applied).preliminary, false)
  assert.equal(of(jobIds.noRegion).region, '')
  assert.equal(of(jobIds.interview).source, 'Recruiter')
  assert.equal(of(jobIds.applied).pages, 1)
  const questions = await listSubmissionQuestionTable(store, undefined, paths)
  assert.equal(questions.length, formFields.length)
})

void test('mail, outreach, tasks and the interview read back whole', async (t) => {
  const { db } = await filled(t)
  const mail = await db.selectFrom('jobApplierMail').select(['state', 'threadId']).execute()
  assert.deepEqual(tally(mail.map(({ state }) => state)), { dismissed: 36, filed: 2, review: 1 })
  assert.equal(new Set(mail.map(({ threadId }) => threadId)).size, 35)
  const { leads } = (await queue(db)).boards[jobIds.outreach]
  assert.deepEqual(tally(leads.map((each) => each.connection)), { connected: 2, none: 3 })
  assert.deepEqual(await taskQueue(db).waiting(), [])

  const { id } = await db.selectFrom('jobApplierInterviews').select('id').executeTakeFirstOrThrow()
  const workflows = new InMemoryWorkflowService()
  const services = { kysely: db, workflowRunService: workflows } as never
  const { items, segments, jobId, state } = await readInterview(services, id)
  assert.deepEqual(
    [segments.length, items.length, jobId, state],
    [109, 12, jobIds.interview, 'done'],
  )
})
