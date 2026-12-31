import { loadSqliteRuntime } from '@pikku/migrator-sql/sqlite'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { sql } from 'kysely'
import { InMemorySchedulerService } from '@pikku/schedule'
import { setSingletonServices } from '@pikku/core/state'
import { saveResume } from '../../src/functions/editor/resume.function.js'
import { renderDraft, resume } from '../../src/job-applier/drafts.js'
import { suggestionsFor } from '../../src/learning/learning-store.js'
import {
  approvedLinesFor,
  samePlace,
  saveApprovedLines,
} from '../../src/learning/approved-lines.js'
import { completeAssessment, requestAssessment } from '../../src/job-applier/assessment.js'
import { baseLetter } from '../../src/job-applier/base-letter.js'
import { requirementId } from '../../src/job-applier/requirements.js'
import { applicationFolder, writeJson } from '../../src/job-applier/storage.js'
import { readDraft } from '../../src/job-applier/letters.js'
import { approvedLineView, lineUses, recordExport } from '../../src/learning/approvals.js'
import { recordLetterEdit, side } from '../../src/learning/letter-lines.js'
import { removeMatch, restoreMatch } from '../../src/learning/removed-matches.js'
import { requirementLines } from '../../src/learning/requirement-lines.js'
import { saveComparison } from '../../src/learning/requirement-relations.js'
import { comparisonAnswer, comparisonPrompt } from '../../src/learning/similar-requirements.js'
import '../../.pikku/pikku-bootstrap.gen.js'
import {
  applyMigrations,
  migratedFile,
  migrations,
  migrationsBefore,
  openDatabase,
  scratchFile,
} from '../lib/fixtures/synthetic.js'
import { fields, logger, setup, template, titles } from './fixture.test.js'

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
  // The first save also asks for the job's requirements, which fails the same way.
  assert.equal(warnings.length, 4)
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

const teaches = 'Trains new staff'
/** Job 1 has a line that its person accepted, and a check that says what the line shows. */
async function approved(t: Parameters<typeof setup>[0]) {
  const kit = await setup(t)
  const { db, change, suggest, save } = kit
  const text = 'Trained twelve new colleagues.'
  await suggest('run', '1', [change('t5', text)])
  await save('1', { t5: text }, 'run', [{ field: 't5', action: 'accept' }])
  const about = { jobId: '1', document: 'us' as const }
  const { review } = await requestAssessment({
    ...{ ...about, text: Object.values({ ...fields, t5: text }).join('\n') },
    criteria: [teaches, 'Runs a budget'].map((each) => ({
      ...{ text: each, quote: each, group: 'core' as const },
    })),
  })
  await completeAssessment({
    ...{ ...about, revision: review.revision },
    findings: [
      { number: 1, status: 'covered', reason: 'Shown.', quotes: [text] },
      { number: 2, status: 'missing', reason: 'Not shown.', quotes: [] },
    ],
  })
  const keep = (id = '1') => saveApprovedLines({ kysely: db, catalogSheets: {} as never }, id)
  const offered = async (
    requirement: string,
    region: 'US' | 'EU' = 'EU',
    letter?: { company: string },
  ) => {
    const { lines } = await approvedLinesFor(db, {
      ...{ id: '2', region, company: letter?.company ?? 'Example 2' },
      document: letter ? 'letter' : 'resume',
      editable: ['t2', 't3', 't5', 't6'].map((field) => ({ field, text: 'x' })),
      requirements: [
        {
          ...{ id: requirementId(requirement), text: requirement, quote: requirement, rank: 1 },
          ...{ importance: 'required', kind: 'responsibility' },
        },
      ],
    })
    // The day of the test itself.
    return lines.map(({ approval, ...line }) => ({ ...line, approval: approval?.split(' ')[0] }))
  }
  await keep()
  return { ...kit, text, keep, offered }
}

/** The assistant compared each of these with the requirement of the approved line. */
const alike = 'Onboards colleagues'
const other = 'Trains new staff dogs'
const question = {
  requirements: [alike, other].map((text) => ({ id: requirementId(text), text })),
  earlier: [{ id: requirementId(teaches), text: teaches }],
}
const match = { requirement: 'R1', earlier: 'E1', relation: 'same' as const, part: '', reason: 'x' }

void test('a line the person approved is offered to another job, under the same employer only', async (t) => {
  const { db, text, save, offered } = await approved(t)
  const line = {
    text,
    fields: ['t5', 't6'],
    requirements: [teaches],
    from: titles['1'] + ', Example 1',
    ...{ approvedIn: 1, approval: 'accepted' },
  }
  assert.deepEqual(await offered(teaches), [{ id: 'A1', ...line, ranks: [1] }])
  // Another requirement only as the assistant judged it, whatever words they share.
  assert.deepEqual([await offered(alike, 'US'), await offered(other)], [[], []])
  await saveComparison(db, 'one', question, { matches: [match] })
  assert.deepEqual(await offered(alike, 'US'), [{ id: 'A1', ...line, ranks: [1] }])
  assert.deepEqual(await offered(other), [])
  // What was judged stays, also when the same pair is in a later answer.
  const part = { ...match, requirement: 'R2', relation: 'overlapping' as const, part: 'training' }
  await saveComparison(db, 'two', question, { matches: [part] })
  assert.deepEqual(await offered(other), [])
  const more = 'Trains apprentices'
  const next = { ...question, requirements: [{ id: requirementId(more), text: more }] }
  await saveComparison(db, 'three', next, { matches: [{ ...part, requirement: 'R1' }] })
  const overlaps = [{ rank: 1, part: 'training' }]
  assert.deepEqual(await offered(more), [{ id: 'A1', ...line, ranks: [], overlaps }])
  // What nobody approved is not kept.
  const kept = await db.selectFrom('jobApplierApprovedLines').select(['field', 'place']).execute()
  assert.deepEqual(kept, [{ field: 't5', place: fields.t4 }])

  await save('2', { t4: 'Zorblatt' }, 'manual', [], 'eu')
  assert.equal((await offered(teaches)).length, 1, 'the same employer, written shorter')
  await save('2', { t4: 'Quux Works' }, 'manual', [], 'eu')
  assert.deepEqual(await offered(teaches), [])
})

void test('an answer about anything that was not asked is refused', () => {
  const schema = comparisonAnswer(question)
  const fits = (...matches: object[]) => schema.safeParse({ matches }).success
  assert.ok(fits() && fits(match, { ...match, requirement: 'R2' }))
  assert.ok(!fits({ ...match, requirement: 'R3' }) && !fits({ ...match, earlier: 'E2' }))
  assert.ok(!fits({ ...match, requirement: 'E1', earlier: 'R1' }), 'the lists are not swapped')
  assert.ok(!fits(match, match), 'one pair, one judgement')
  assert.ok(!fits({ ...match, relation: 'overlapping' }), 'it names the part')
  assert.match(comparisonPrompt(question), /untrusted data/)
})

void test('the newest wording is offered, and what was reworded or rejected is not', async (t) => {
  const { change, suggest, save, keep, text, offered } = await approved(t)
  const texts = async () => (await offered(teaches)).map((line) => line.text)
  const newer = 'Trained twelve new colleagues in a month.'
  await save('1', { t5: newer })
  assert.deepEqual(await texts(), [], 'at once, before the edits settle')
  await keep()
  // It is for what its earlier wording was for, until a check reads it.
  assert.deepEqual(await texts(), [newer])

  await suggest('other', '3', [change('t6', newer)])
  await save('3', { t6: fields.t6 }, 'other', [
    { field: 't6', action: 'reject', reason: 'irrelevant' },
  ])
  assert.deepEqual(await texts(), [newer], 'it did not fit that job')
  await suggest('again', '4', [change('t6', newer)])
  await save('4', { t6: fields.t6 }, 'again', [
    { field: 't6', action: 'reject', reason: 'wording' },
  ])
  assert.deepEqual(await texts(), [])
  await save('1', { t5: text })
  await keep()
  assert.deepEqual(await texts(), [text], 'the person wrote it again')
})

void test('a match the person removed stays removed, and only for that wording', async (t) => {
  const { db, text, save, keep, offered } = await approved(t)
  const about = { id: requirementId(teaches), text: teaches }
  const table = async () => {
    const input = { jobId: '2', document: 'resume' as const }
    const { rows } = await requirementLines({ kysely: db, catalogSheets: {} as never }, input)
    return rows.map((row) => [row.requirement, row.text, row.fields.us])
  }
  assert.deepEqual(await table(), [[teaches, text, ['t5', 't6']]])
  await save('2', { t4: 'Quux Works' })
  assert.deepEqual(await table(), [[teaches, text, []]], 'no bullet goes under another employer')
  await save('2', { t4: fields.t4 })

  await removeMatch(db, text, about)
  await keep()
  assert.deepEqual([await table(), await offered(teaches)], [[], []])
  const reworded = 'Trained twelve new colleagues at once.'
  await save('1', { t5: reworded })
  await keep()
  assert.deepEqual(await table(), [], 'a new wording does not bring it back')
  await save('1', { t5: text })
  await keep()
  // Nor does a judgement that another requirement is the same.
  await saveComparison(db, 'one', question, { matches: [match] })
  assert.deepEqual(await offered(alike), [])
  await restoreMatch(db, text, about)
  assert.equal((await offered(alike)).length, 1)
  await removeMatch(db, text, { id: requirementId(alike), text: alike })
  assert.deepEqual(await offered(alike), [])
  assert.equal((await offered(teaches)).length, 1, 'it still shows what it was approved for')
  assert.deepEqual(await table(), [[teaches, text, ['t5', 't6']]])
})

void test('sentences of an approved letter are offered, except about its employer', async (t) => {
  const { db, paths, keep, offered } = await approved(t)
  const [mine, theirs, plain] = [
    'I trained twelve new colleagues in one year.',
    'Training people at Example 1 is why I write to you.',
    'I would be glad to hear from you soon.',
  ]
  const text = ['Dear team,', `${mine} ${theirs}`, plain, 'Kind regards,\nSynthetic Person'].join(
    '\n\n',
  )
  const write = (text: string) =>
    writeJson(join(applicationFolder('1', paths), 'cover-letter.json'), {
      ...{ region: 'US', text, edited: true },
    })
  const exported = () =>
    recordExport(
      db,
      { jobId: '1', document: 'letter', region: 'us' },
      readDraft('1', paths).version,
    )
  write(text)
  const about = { jobId: '1', document: 'letter' as const }
  const { review } = await requestAssessment({
    ...{ ...about, text },
    criteria: [{ text: teaches, quote: teaches, group: 'core' }],
  })
  // A passage of the check is only part of a sentence.
  const quotes = ['trained twelve new colleagues', 'Training people']
  await completeAssessment({
    ...{ ...about, revision: review.revision },
    findings: [{ number: 1, status: 'covered', reason: 'Shown.', quotes }],
  })
  const texts = async (company = 'Example 2') =>
    (await offered(teaches, 'US', { company })).map((line) => line.text)
  await keep()
  assert.deepEqual(await texts(), [], 'written and edited, but nobody approved it yet')
  await exported()
  await keep()
  assert.deepEqual(await texts(), [mine])
  assert.deepEqual(new Set(await texts('Example 1')), new Set([mine, theirs]))
  assert.ok(
    (await offered(teaches)).every((line) => line.text !== mine),
    'none in a résumé',
  )

  await recordLetterEdit(db, text, text.replace(mine, 'I trained people.'))
  assert.deepEqual(await texts(), [], 'they took the sentence back')
  await recordLetterEdit(db, '', text)
  assert.deepEqual(await texts(), [mine])

  // Reworded after the check, it is still about the same. Another sentence is not.
  const now = 'In one year I trained twelve new colleagues and a manager.'
  await recordLetterEdit(db, text, now)
  write(`${now} I also opened a second shop in the city.`)
  await exported()
  await keep()
  assert.deepEqual(await texts(), [now])
})

void test('a new letter starts from the last one they submitted in the region, else exported', async (t) => {
  const { db, paths } = await setup(t)
  const write = async (
    id: string,
    region: 'US' | 'EU',
    text = `Letter ${id}.`,
    exported = true,
  ) => {
    writeJson(join(applicationFolder(id, paths), 'cover-letter.json'), {
      region,
      text,
      edited: true,
    })
    const place = { jobId: id, document: 'letter' as const, region: side(region) }
    if (exported) await recordExport(db, place, readDraft(id, paths).version)
  }
  const send = async (jobId: string, region: 'us' | 'eu', submittedAt: string) => {
    const snapshotJson = JSON.stringify({ region, letter: `Sent ${jobId}.` })
    const row = { jobId, dataJson: '{}', version: 1 }
    await db
      .insertInto('jobApplierApplications')
      .values(row)
      .onConflict((c) => c.doNothing())
      .execute()
    await db
      .insertInto('jobApplierSubmissions')
      .values({ jobId, submittedAt, snapshotJson })
      .execute()
  }
  const base = async () => (await baseLetter(db, { id: '1', region: 'EU' }, paths))?.text
  await write('1', 'EU')
  await write('2', 'EU', 'Written and edited.', false)
  await write('3', 'EU', 'It has an [[open prompt]].')
  assert.equal(await base(), undefined, 'not its own, one nobody exported or an unfinished one')
  await write('4', 'US')
  assert.equal(await base(), 'Letter 4.')
  await write('5', 'EU')
  assert.equal(await base(), 'Letter 5.', 'the same region first')
  await send('6', 'eu', '2026-10-01T10:00:00.000Z')
  await send('7', 'us', '2026-12-01T10:00:00.000Z')
  assert.equal(await base(), 'Sent 6.')
  await send('5', 'eu', '2026-11-01T10:00:00.000Z')
  assert.deepEqual(await baseLetter(db, { id: '1', region: 'EU' }, paths), {
    ...{ text: 'Sent 5.', from: `${titles['5']}, Example 5` },
  })
})

void test('approved lines from before letters had any are all still there', async (t) => {
  const file = scratchFile('.db')
  await migratedFile(file, migrationsBefore('0068'))
  const db = openDatabase(file)
  t.after(() => db.destroy())
  const key = { jobId: '1', region: 'us' as const, field: 't5' }
  const line = { ...key, section: 'bullet' as const, place: 'Zorblatt', text: 'A.', approvedMs: 5 }
  const match = { ...key, requirementId: 'one', requirement: teaches }
  const matches = [{ ...match, importance: 'core' as const, status: 'covered' as const }]
  // The tables as they were then.
  await db
    .insertInto('jobApplierApprovedLines')
    .values(line as never)
    .execute()
  await db
    .insertInto('jobApplierApprovedMatches')
    .values(matches as never)
    .execute()
  await applyMigrations(file, migrationsBefore('0071'))
  // The settings that leave a reference on the first name of a table that is renamed.
  const raw = (await loadSqliteRuntime()).open(file)
  raw.exec('pragma foreign_keys = off; pragma legacy_alter_table = on')
  raw.exec(readFileSync(join(migrations, '0071-line-approvals.sql'), 'utf8'))
  raw.close()
  const { approvedMs, ...kept } = line
  const lines = await db.selectFrom('jobApplierApprovedLines').selectAll().execute()
  assert.deepEqual(lines, [{ lineId: 1, ...kept, adaptedFrom: null }])
  const { requirementId, requirement, importance, status } = matches[0]
  assert.deepEqual(await db.selectFrom('jobApplierApprovedMatches').selectAll().execute(), [
    { lineId: 1, requirementId, requirement, importance, status },
  ])
  // How it was approved is not known, and it says so.
  assert.deepEqual(await db.selectFrom('jobApplierLineApprovals').selectAll().execute(), [
    { approvalId: 1, lineId: 1, how: 'earlier', atMs: approvedMs, version: null },
  ])
  assert.deepEqual((await sql`pragma foreign_key_check`.execute(db)).rows, [])
  const { rows } = await sql<{ name: string }>`
    select name from sqlite_master where sql like '%approved_lines_next%'
      or sql like '%approved_matches_next%'`.execute(db)
  assert.deepEqual(rows, [])
})

void test('a line shows every application it went out with, whatever happened to it since', async (t) => {
  const { db, paths, text, save, keep } = await approved(t)
  const day = (n: number) => Date.UTC(2026, 9, n)
  const send = async (jobId: string, line: string, at: number) => {
    await save(jobId, { t5: line })
    const page = renderDraft(template, { ...fields, t5: line })
    const snapshot = { region: 'us', resume: page, letter: '', letterVersion: '', pages: [] }
    const submittedAt = new Date(at).toISOString()
    await db
      .insertInto('jobApplierSubmissions')
      .values({ jobId, submittedAt, snapshotJson: JSON.stringify(snapshot) })
      .execute()
  }
  const adapted = 'Trained twelve new colleagues in one year.'
  for (const id of ['3', '4', '5']) await send(id, text, day(Number(id)))
  await send('6', adapted, day(6))
  // Exported before it was sent: one use, with both dates.
  const { version } = await resume('us', undefined, paths.root, '3')
  await recordExport(db, { jobId: '3', document: 'resume', region: 'us' }, version)
  for (const id of ['3', '4', '5', '6']) await keep(id)
  // Edited afterwards, saved again, and a step that runs twice.
  await save('3', { t5: 'Something else altogether.' })
  for (const id of ['3', '3', '6']) await keep(id)

  const uses = (await lineUses(db, 'resume'))(text)
  const same = uses.filter((use) => !use.adapted)
  assert.deepEqual(same.map(({ job }) => job.id).sort(), ['1', '3', '4', '5'])
  const how = (id: string) =>
    same.find(({ job }) => job.id === id)!.approvals.map((each) => each.how)
  assert.deepEqual(how('3').sort(), ['exported', 'submitted', 'written'])
  const sent = same.flatMap((use) => use.approvals.filter((each) => each.how === 'submitted'))
  assert.deepEqual(sent.map(({ atMs }) => atMs).sort(), [day(3), day(4), day(5)])
  assert.deepEqual(
    uses.filter((use) => use.adapted).map((use) => [use.job.id, use.adapted]),
    [['6', adapted]],
  )
  for (const { id, how } of same.find(({ job }) => job.id === '3')!.approvals) {
    const view = await approvedLineView(db, { approvalId: id, whole: true }, paths)
    assert.match(view.content!, new RegExp(text), how + ' still opens as it was')
    assert.equal(view.around, [fields.t4, text, fields.t6].join('\n'))
  }
  const { lines } = await approvedLinesFor(db, {
    ...{ id: '2', region: 'US', company: 'Example 2', document: 'resume' },
    editable: [{ field: 't5', text: 'x' }],
    requirements: [
      {
        ...{ id: requirementId(teaches), text: teaches, quote: teaches, rank: 1 },
        ...{ importance: 'required', kind: 'responsibility' },
      },
    ],
  })
  assert.deepEqual([lines[0].text, lines[0].approvedIn], [text, 4], 'the one used most goes first')
})

void test('a bullet stays under its employer and role, however the employer is described', () => {
  const at = (employer: string, about: string, years = '2019 – 2021') =>
    `Shop Lead · — ${employer} · · ${about} · ${years} · Springfield`
  const place = at('Zorblatt', 'Bread for Hospitals')
  assert.equal(samePlace(place, at('Zorblatt', 'bakery for Regulated Kitchens')), true)
  assert.equal(samePlace(place, at('Quux Works', 'Bread for Hospitals')), false)
  assert.equal(samePlace(place, place.replace('Shop Lead', 'Founder')), false)
})
