import assert from 'node:assert/strict'
import { join } from 'node:path'
import { test } from 'node:test'
import { localSheetStore } from '../../src/job-applier/local-sheet-store.js'
import { importJobs, readTracker, updateTracker } from '../../src/job-applier/tracker.js'
import type { TrackerChange } from '../../src/job-applier/tracker.schemas.js'
import type { z } from 'zod'
import { writeJson } from '../../src/job-applier/storage.js'
import { fields, setup } from './fixture.test.js'

async function tracked(t: Parameters<typeof setup>[0]) {
  const kit = await setup(t)
  const { db, paths } = kit
  const store = localSheetStore(db, undefined, paths)
  await importJobs(db, paths)
  const patch = async (change: z.infer<typeof TrackerChange>['patch']) => {
    const { jobs } = await readTracker(db, store, paths)
    const { version } = jobs.find((job) => job.id === '1')!
    return updateTracker(db, store, { jobId: '1', version, patch: change }, paths)
  }
  const outcomes = async (stage: 'completed' | 'submitted' = 'completed') =>
    Object.fromEntries(
      (
        await db
          .selectFrom('jobApplierLearningOutcomes as o')
          .innerJoin('jobApplierLearningSuggestions as s', 's.suggestionId', 'o.suggestionId')
          .select(['s.runId', 's.field', 'o.outcome', 'o.finalText'])
          .where('o.stage', '=', stage)
          .execute()
      ).map((o) => [o.runId + ' ' + o.field, [o.outcome, o.finalText]]),
    )
  return { ...kit, patch, outcomes }
}

void test('the tick and the submission each record kept, reworded, reverted and pending', async (t) => {
  const { change, suggest, save, patch, outcomes, events } = await tracked(t)
  await suggest('run', '1', [
    change('t2', 'Kept headline'),
    change('t3', 'Accepted summary'),
    change('t5', 'Rejected bullet'),
    change('t6', 'Never looked at'),
  ])
  await save('1', { t2: 'Kept headline', t3: 'Accepted summary' }, 'run', [
    { field: 't2', action: 'accept' },
    { field: 't3', action: 'accept' },
  ])
  await save('1', { t5: fields.t5 }, 'run', [{ field: 't5', action: 'reject' }])
  await save('1', { t3: 'Accepted summary, then reworded' })
  await patch({ completed: ['resume'] })
  assert.deepEqual(await outcomes(), {
    'run t2': ['kept', 'Kept headline'],
    'run t3': ['reworded', 'Accepted summary, then reworded'],
    'run t5': ['reverted', fields.t5],
    'run t6': ['pending', fields.t6],
  })
  assert.deepEqual(await outcomes('submitted'), {})

  await save('1', { t2: fields.t2 })
  await patch({ status: 'Applied' })
  assert.deepEqual((await outcomes('submitted'))['run t2'], ['reverted', fields.t2])
  assert.deepEqual((await outcomes())['run t2'], ['kept', 'Kept headline'])
  assert.deepEqual(
    (await events()).filter((e) => !e.field).map((e) => [e.kind, e.jobId]),
    [
      ['completed', '1'],
      ['submitted', '1'],
    ],
  )
})

void test('ticking again replaces the outcome, and an older run keeps only what was decided', async (t) => {
  const { change, suggest, save, patch, outcomes } = await tracked(t)
  await suggest('first', '1', [change('t2', 'First headline'), change('t3', 'First summary')])
  await save('1', { t2: 'First headline' }, 'first', [{ field: 't2', action: 'accept' }])
  await new Promise((resolve) => setTimeout(resolve, 2))
  await suggest('second', '1', [change('t3', 'Second summary')])
  await patch({ completed: ['resume'] })
  assert.deepEqual(await outcomes(), {
    'first t2': ['kept', 'First headline'],
    'second t3': ['pending', fields.t3],
  })
  await patch({ completed: [] })
  await save('1', { t3: 'Second summary' }, 'second', [{ field: 't3', action: 'accept' }])
  await patch({ completed: ['resume'] })
  assert.deepEqual((await outcomes())['second t3'], ['kept', 'Second summary'])
})

void test('an accept whose record was lost still has the right outcome', async (t) => {
  const { db, change, suggest, save, patch, outcomes } = await tracked(t)
  await suggest('run', '1', [
    change('t2', 'Changed', { placeholder: 'result?' }),
    change('t3', 'No'),
  ])
  await save('1', { t2: 'Changed [[result?]]', t3: fields.t3 }, 'run', [
    { field: 't2', action: 'accept' },
    { field: 't3', action: 'reject' },
  ])
  await db.deleteFrom('jobApplierLearningEvents').execute()
  await save('1', { t2: 'Changed and doubled sign-ups' })
  await patch({ completed: ['resume'] })
  assert.deepEqual(await outcomes(), {
    'run t2': ['kept', 'Changed and doubled sign-ups'],
    'run t3': ['reverted', fields.t3],
  })
})

void test('the tick is saved when its outcomes cannot be', async (t) => {
  const { db, change, suggest, patch } = await tracked(t)
  await suggest('run', '1', [change('t2', 'Changed')])
  await db.schema.dropTable('jobApplierLearningOutcomes').execute()
  const warn = t.mock.method(console, 'warn', () => {})
  assert.deepEqual((await patch({ completed: ['resume'] })).completed, ['resume'])
  assert.equal(warn.mock.callCount(), 1)
})

void test('a regeneration between two ticks leaves no outcome of the suggestions it took away', async (t) => {
  const { change, suggest, save, patch, outcomes } = await tracked(t)
  await suggest('first', '1', [change('t2', 'A'), change('t3', 'B'), change('t5', 'C')])
  await patch({ completed: ['resume'] })
  assert.equal(Object.keys(await outcomes()).length, 3)
  await patch({ completed: [] })
  await new Promise((resolve) => setTimeout(resolve, 2))
  await suggest('second', '1', [change('t3', 'D')])
  await save('1', { t3: 'D' }, 'second', [{ field: 't3', action: 'accept' }])
  await patch({ completed: ['resume'] })
  assert.deepEqual(await outcomes(), { 'second t3': ['kept', 'D'] })
})

void test('a submission confirmed by a receipt records its outcomes once', async (t) => {
  const { change, suggest, save, outcomes, events, db, paths } = await tracked(t)
  await suggest('run', '1', [change('t2', 'Kept headline')])
  await save('1', { t2: 'Kept headline' }, 'run', [{ field: 't2', action: 'accept' }])
  writeJson(join(paths.local, 'applications', '1', 'target.json'), {
    submitted: { confirmed: '2026-01-02T00:00:00.000Z' },
  })
  await importJobs(db, paths)
  await importJobs(db, paths)
  assert.deepEqual(await outcomes('submitted'), { 'run t2': ['kept', 'Kept headline'] })
  assert.equal((await events()).filter((e) => e.kind === 'submitted').length, 1)
})
