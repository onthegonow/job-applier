import assert from 'node:assert/strict'
import { test } from 'node:test'
import { InMemorySchedulerService } from '@pikku/schedule'
import { setSingletonServices } from '@pikku/core/state'
import { saveResume } from '../../src/functions/editor/resume.function.js'
import { resume } from '../../src/job-applier/drafts.js'
import { removeJobLearning, suggestionsFor } from '../../src/learning/learning-store.js'
import '../../.pikku/pikku-bootstrap.gen.js'
import { fields, logger, setup } from './fixture.test.js'

void test('accept, reject, undo, bulk and hand edits each add a row, and an undo deletes nothing', async (t) => {
  const { change, suggest, save, events, db } = await setup(t)
  await suggest('run', '1', [
    change('t2', 'Builder of better tools'),
    change('t3', 'Makes useful things for teams.'),
    change('t5', 'Ran the best workshop.', { placeholder: 'which [result]?', example: 'It grew.' }),
    change('t1', 'Not an editable field'),
  ])
  const stored = await suggestionsFor(db, '1', 'us')
  assert.deepEqual(
    stored
      .map((s) => [s.field, s.section, s.originalText])
      .sort((a, b) => String(a).localeCompare(String(b))),
    [
      ['t2', 'headline', fields.t2],
      ['t3', 'summary', fields.t3],
      ['t5', 'bullet', fields.t5],
    ],
  )
  await save('1', { t2: 'Builder of better tools' }, 'run', [
    { field: 't2', action: 'accept', opened: true },
  ])
  await save('1', { t2: fields.t2 }, 'run', [{ field: 't2', reopen: true }])
  await save('1', { t2: fields.t2 }, 'run', [{ field: 't2', action: 'reject', reason: 'length' }])
  await save(
    '1',
    { t3: 'Makes useful things for teams.', t5: 'Ran the best workshop. [[which result?]]' },
    'run',
    [
      { field: 't3', action: 'accept', batch: 2 },
      { field: 't5', action: 'accept', batch: 2 },
    ],
  )
  await save('1', { t5: 'Ran the best workshop. Twice.' })
  await save('1', { t6: 'Wrote and taught the handbook.' })
  await save('1', { t1: 'New Name', t4: 'Another employer' })
  const rows = await events()
  assert.deepEqual(
    rows.map((e) => [e.kind, e.field, e.batch, e.opened, e.reason, !!e.suggestionId]),
    [
      ['accept', 't2', 1, 1, null, true],
      ['undo', 't2', 1, 0, null, true],
      ['reject', 't2', 1, 0, 'length', true],
      ['accept', 't3', 2, 0, null, true],
      ['accept', 't5', 2, 0, null, true],
      ['edit', 't5', 1, 0, null, true],
      ['edit', 't6', 1, 0, null, false],
    ],
    'contact details and employers are never recorded',
  )
  assert.equal(rows[5].textAfter, 'Ran the best workshop. Twice.')
})

void test('the saved text decides between accept and reject when a redo repeats an old click', async (t) => {
  const { change, suggest, save, events } = await setup(t)
  await suggest('run', '1', [change('t2', 'Changed'), change('t3', 'Changed too')])
  await save('1', { t2: 'Changed', t3: fields.t3 }, 'run', [
    { field: 't2', action: 'reject', reason: 'wording' },
    { field: 't3', action: 'accept' },
  ])
  assert.deepEqual(
    (await events()).map((e) => [e.kind, e.reason]),
    [
      ['accept', null],
      ['reject', null],
    ],
  )
})

void test('writing a résumé again marks the old suggestions superseded once and keeps them', async (t) => {
  const { db, change, suggest, save, events } = await setup(t)
  await suggest('first', '1', [change('t2', 'One'), change('t3', 'Two')])
  await save('1', { t2: 'One' }, 'first', [{ field: 't2', action: 'accept' }])
  await suggest('other-resume', '1', [change('t2', 'Elsewhere')], 'EU')
  await new Promise((resolve) => setTimeout(resolve, 2))
  await suggest('second', '1', [change('t2', 'Three')])
  await suggest('second', '1', [change('t2', 'Four')])
  assert.deepEqual(
    (await events()).map((e) => [e.kind, e.runId, e.field]),
    [
      ['accept', 'first', 't2'],
      ['superseded', 'first', 't2'],
      ['superseded', 'first', 't3'],
    ],
  )
  const stored = await suggestionsFor(db, '1', 'us')
  assert.deepEqual(
    stored.map((s) => [s.runId, s.proposedText]),
    [
      ['second', 'Four'],
      ['first', 'One'],
      ['first', 'Two'],
    ],
  )
})

void test('an edit of a main résumé is recorded without a job', async (t) => {
  const { save, events } = await setup(t)
  await save(undefined, { t3: 'A lasting change.' })
  const [event] = await events()
  assert.deepEqual(
    [event.kind, event.jobId, event.resume, event.section],
    ['edit', null, 'us', 'summary'],
  )
})

void test('a save returns before it is recorded, and succeeds when recording cannot', async (t) => {
  const { db, paths, events } = await setup(t)
  const synced: number[] = []
  const catalogSheets = { requestSync: async () => void synced.push(1) }
  const warnings: string[] = []
  const log = { ...(logger as object), warn: (text: string) => void warnings.push(text) }
  const input = async (text: string) => {
    const { version, fields: now } = await resume('us', undefined, paths.root, '1')
    return {
      region: 'us' as const,
      jobId: '1',
      changes: { t3: [now.t3, text] },
      expectedVersion: version,
    }
  }
  const run = async (schedulerService: unknown, text: string) =>
    (await saveResume.func(
      { catalogSheets, kysely: db, logger: log, schedulerService } as never,
      await input(text),
      { rpc: { invoke: () => Promise.reject(new TypeError('Private text')) } } as never,
    ))!
  const failing = { scheduleRPC: () => Promise.reject(new TypeError('Private text')) }
  assert.equal((await run(failing, 'One')).fields.t3, 'One')
  const throwing = {
    scheduleRPC() {
      throw new TypeError('Private text')
    },
  }
  assert.equal((await run(throwing, 'Two')).fields.t3, 'Two')
  assert.equal((await run(undefined, 'Three')).fields.t3, 'Three')
  assert.equal(warnings.length, 3)
  assert.doesNotMatch(warnings.join(), /Private/)

  // Pikku's own scheduler, with a database that refuses every row.
  await db.schema.alterTable('jobApplierLearningEvents').renameTo('gone').execute()
  const scheduler = new InMemorySchedulerService()
  const errors: string[] = []
  setSingletonServices({
    kysely: db,
    logger: { ...(logger as object), error: (text: string) => void errors.push(text) },
  } as never)
  assert.equal((await run(scheduler, 'Four')).fields.t3, 'Four')
  assert.equal(errors.length, 0, 'the save did not wait')
  while (!errors.length) await new Promise((resolve) => setTimeout(resolve, 2))
  assert.doesNotMatch(errors.join(), /Four/)

  await db.schema.alterTable('gone').renameTo('jobApplierLearningEvents').execute()
  await run(scheduler, 'Five')
  while (!(await events()).length) await new Promise((resolve) => setTimeout(resolve, 2))
  assert.equal((await events())[0].textAfter, 'Five')
  assert.equal(synced.length, 5)
})

void test('suggestions reach the person when they cannot be stored', async (t) => {
  const { db, change, suggest } = await setup(t)
  await db.schema.dropTable('jobApplierLearningSuggestions').execute()
  await suggest('run', '1', [change('t2', 'One')])
})

void test('removing a job removes its records and nobody else’s', async (t) => {
  const { db, change, suggest, save, events } = await setup(t)
  for (const id of ['1', '2']) {
    await suggest('run-' + id, id, [change('t2', 'One')])
    await save(id, { t2: 'One' }, 'run-' + id, [{ field: 't2', action: 'accept' }])
  }
  const [first] = await events()
  await db
    .insertInto('jobApplierLearningSupport')
    .values({ ruleId: 'rule', eventId: first.eventId })
    .execute()
  await removeJobLearning(db, '1')
  assert.deepEqual(
    (await events()).map((e) => e.jobId),
    ['2'],
  )
  assert.deepEqual(await suggestionsFor(db, '1', 'us'), [])
  assert.equal((await suggestionsFor(db, '2', 'us')).length, 1)
  assert.deepEqual(await db.selectFrom('jobApplierLearningSupport').selectAll().execute(), [])
})
