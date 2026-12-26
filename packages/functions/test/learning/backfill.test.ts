import assert from 'node:assert/strict'
import { join } from 'node:path'
import { test } from 'node:test'
import { writeJson, writePrivate } from '../../src/job-applier/storage.js'
import { recoverDecisions } from '../../src/learning/backfill.js'
import type { Db } from '../../src/learning/learning-store.js'
import { fields, setup, type Change } from './fixture.test.js'

const text = 'Reviewed'
async function oldRun(db: Db, runId: string, id: string, changes: Change[], extra: object = {}) {
  const output = {
    id,
    region: 'US',
    document: 'resume',
    version: 'v',
    contextHash: 'c',
    source: '',
    text: 'Whole résumé',
    changes,
    critique: Object.fromEntries(
      'opening proof stiffness flow specificity coverage accuracy economy'
        .split(' ')
        .map((k) => [k, text]),
    ),
    validation: { openingSupported: true, factsSupported: true, concerns: [], findings: [] },
    eligible: true,
    ...extra,
  }
  await db
    .insertInto('workflowRuns')
    .values({
      workflowRunId: runId,
      workflow: 'generateReviewedDocument',
      status: 'completed',
      input: '{}',
      output: JSON.stringify(output),
      createdAt: '2026-01-02 03:04:05',
    } as never)
    .execute()
}

async function past(t: Parameters<typeof setup>[0]) {
  const kit = await setup(t)
  const { db, paths, change, save } = kit
  await oldRun(db, 'old', '1', [
    change('t2', 'Accepted headline', { placeholder: 'which [result]?' }),
    change('t3', 'Rejected summary'),
    change('t5', 'Accepted bullet'),
    change('t6', 'Never looked at'),
  ])
  writeJson(join(paths.local, 'applications', '1', 'resume-US-run.json'), 'old')
  await save('1', { t2: 'Accepted headline [[which result?]]', t3: fields.t3 }, 'old', [
    { field: 't2' },
    { field: 't3' },
  ])
  // Accepted and reworded in the same save, which old saves could not tell apart.
  await save('1', { t5: 'Something else' }, 'old', [{ field: 't5' }])
  await save('1', { t2: 'Reworded later' })
  // As before this feature: the files are there and nothing was recorded.
  await db.deleteFrom('jobApplierLearningEvents').execute()
  return kit
}
const counts = {
  runs: 1,
  unreadable: 0,
  suggestions: 4,
  accepted: 1,
  rejected: 1,
  unknown: 1,
  undecided: 1,
}

void test('a dry run counts and writes nothing', async (t) => {
  const { db, events } = await past(t)
  const result = await recoverDecisions(db)
  assert.deepEqual(result, { written: false, ...counts })
  assert.deepEqual(await events(), [])
  assert.deepEqual(await db.selectFrom('jobApplierLearningRuns').selectAll().execute(), [])
  assert.deepEqual(await db.selectFrom('jobApplierLearningSuggestions').selectAll().execute(), [])
})

void test('accept and reject are recovered, the unclear one is unknown, and a repeat adds nothing', async (t) => {
  const { db, events } = await past(t)
  assert.deepEqual(await recoverDecisions(db, { write: true }), { written: true, ...counts })
  const rows = await events()
  assert.deepEqual(
    rows.map((e) => [e.kind, e.field, e.textAfter, e.recovered]),
    [
      ['accept', 't2', 'Accepted headline [[which result?]]', 1],
      ['reject', 't3', fields.t3, 1],
      ['unknown', 't5', null, 1],
    ],
  )
  assert.equal(rows[0].atMs, Date.UTC(2026, 0, 2, 3, 4, 5))
  assert.equal((await recoverDecisions(db, { write: true })).runs, 0)
  assert.equal((await events()).length, 3)
})

void test('runs that are gone, refused, damaged or already recorded are left alone', async (t) => {
  const { db, paths, change, suggest, events } = await setup(t)
  const name = (id: string, run: string) =>
    writeJson(join(paths.local, 'applications', id, 'resume-US-run.json'), run)
  name('1', 'emptied')
  await oldRun(db, 'emptied', '1', [])
  await db.updateTable('workflowRuns').set({ output: null }).execute()
  name('2', 'missing')
  name('3', 'refused')
  await oldRun(db, 'refused', '3', [change('t2', 'Untrue')], { eligible: false })
  name('4', 'recorded')
  await oldRun(db, 'recorded', '4', [change('t2', 'New')])
  await suggest('recorded', '4', [change('t2', 'New')])
  name('5', 'elsewhere')
  await oldRun(db, 'elsewhere', '6', [change('t2', 'Another job')])
  writePrivate(join(paths.local, 'applications', '6', 'resume-US-run.json'), '{broken')
  name('999', 'untracked')
  const result = await recoverDecisions(db, { write: true })
  assert.deepEqual([result.runs, result.unreadable, result.suggestions], [0, 3, 0])
  assert.deepEqual(await events(), [])
})

void test('a decision recorded as it happened is not recovered a second time', async (t) => {
  const { db, change, save, events } = await setup(t)
  await oldRun(db, 'old', '1', [change('t2', 'Accepted headline')])
  await save('1', { t2: 'Accepted headline' }, 'old', [{ field: 't2', action: 'accept' }])
  assert.equal((await recoverDecisions(db, { write: true })).suggestions, 1)
  assert.deepEqual(
    (await events()).map((e) => [e.kind, e.recovered]),
    [['accept', 0]],
  )
})
