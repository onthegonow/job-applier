import { loadSqliteRuntime } from '@pikku/migrator-sql/sqlite'
import assert from 'node:assert/strict'
import { readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { sql } from 'kysely'
import { InMemorySchedulerService } from '@pikku/schedule'
import { setSingletonServices } from '@pikku/core/state'
import { saveResume } from '../../src/functions/editor/resume.function.js'
import { renderDraft, resume } from '../../src/job-applier/drafts.js'
import { takeInByHand } from '../../src/job-applier/outreach-check.js'
import { saveSorted } from '../../src/learning/approved-messages.js'
import { suggestionsFor, type RuleFor } from '../../src/learning/learning-store.js'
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
import { InMemoryWorkflowService } from '@pikku/core/services/in-memory-workflow'
import { pikkuServices } from '#pikku/setup'
import '../../.pikku/pikku-bootstrap.gen.js'
import { watchTextTask, clearTextTask } from '../../src/functions/assistant/text-task.function.js'
import {
  chooseRuleEvidence,
  readRuleSuggestions,
  saveRuleSuggestions,
  startRuleSuggestions,
  startRuleTask,
  suggestRulesSoon,
} from '../../src/functions/workflow/learning.function.js'
import { cleanRule, namesIn, properNames, ruleProblem } from '../../src/learning/rule-check.js'
import { messagePreferences, preferencesFor } from '../../src/learning/preferences.js'
import { listRules, saveRule, setLearning, switchRule } from '../../src/learning/rules.js'
import {
  chooseEvidence,
  evidenceFor,
  RuleAnswer,
  rulePrompt,
  saveSuggestions,
} from '../../src/learning/suggest-rules.js'
import { setProviderForTests } from '../../src/providers/registry.js'
import { fakeProvider, type FakeReply } from '../providers/fake-provider.js'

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

void test('the rules from before messages had any keep every row, and each new one is for one thing', async (t) => {
  const file = scratchFile('.db')
  await migratedFile(file, migrationsBefore('0075'))
  const db = openDatabase(file)
  t.after(() => db.destroy())
  const row = (ruleId: string, resume: 'us' | null, origin: 'learned' | 'typed' | 'peers') => ({
    ...{ ruleId, pattern: resume ? 0 : 1, resume, text: 'Rule ' + ruleId, kind: 'style' as const },
    ...{ section: 'bullet' as const, titleGroup: resume && 'Registered Nurse', origin },
    ...{ status: 'on' as const, contested: 1, createdMs: 5, switchedOnMs: 6, confirmedMs: 7 },
  })
  const old = [row('a', 'us', 'learned'), row('b', null, 'peers'), row('c', 'us', 'typed')]
  const insert = (values: object) =>
    db
      .insertInto('jobApplierLearningRules')
      .values(values as never)
      .execute()
  const support = (values: object) =>
    db
      .insertInto('jobApplierLearningSupport')
      .values(values as never)
      .execute()
  await insert(old)
  for (const eventId of [1, 2]) await support({ ruleId: 'a', eventId })
  // The starting rules are there as well.
  const rules = sql<object>`select * from job_applier_learning_rules order by rule_id`
  const before = (await rules.execute(db)).rows
  const raw = (await loadSqliteRuntime()).open(file)
  raw.exec('pragma foreign_keys = off; pragma legacy_alter_table = on')
  raw.exec(readFileSync(join(migrations, '0075-message-rules.sql'), 'utf8'))
  raw.close()
  assert.ok(before.length > old.length)
  assert.deepEqual(
    (await rules.execute(db)).rows,
    before.map((each) => ({ ...each, personGroup: null })),
  )
  assert.deepEqual(await db.selectFrom('jobApplierLearningSupport').selectAll().execute(), [
    { ruleId: 'a', eventId: 1, lineId: null },
    { ruleId: 'a', eventId: 2, lineId: null },
  ])
  const message = { ...row('d', null, 'learned'), pattern: 0, personGroup: 'recruiter' }
  await insert(message)
  await support({ ruleId: 'd', lineId: 1 })
  await assert.rejects(insert({ ...message, ruleId: 'e', pattern: 1 }), /CHECK/)
  await assert.rejects(insert({ ...message, ruleId: 'e', resume: 'us' }), /CHECK/)
  await assert.rejects(insert({ ...message, ruleId: 'e', personGroup: null }), /CHECK/)
  await assert.rejects(support({ ruleId: 'd', lineId: 1 }), /UNIQUE/)
  await assert.rejects(support({ ruleId: 'a', eventId: 1 }), /UNIQUE/)
  await assert.rejects(support({ ruleId: 'd' }), /CHECK/)
  assert.deepEqual((await sql`pragma foreign_key_check`.execute(db)).rows, [])
  const { rows } = await sql<{ name: string }>`
    select name from sqlite_master where sql like '%learning_%_new%'`.execute(db)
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

const us = { resume: 'us' as const, personGroup: null }
const eu = { resume: 'eu' as const, personGroup: null }
const job7 = { id: '7', region: 'US', title: titles[7], document: 'resume' } as never
const steps = {
  chooseRuleEvidence,
  startRuleTask,
  watchTextTask,
  saveRuleSuggestions,
  clearTextTask,
}

type Kit = Awaited<ReturnType<typeof setup>>
/** A job whose bullet the person accepted and then reworded. */
async function edit(kit: Kit, id: string) {
  const run = 'run-' + id
  await kit.suggest(run, id, [
    kit.change('t5', 'Proposed secret bullet ' + id),
    kit.change('t3', 'Proposed summary ' + id),
  ])
  await kit.save(id, { t5: 'Proposed secret bullet ' + id }, run, [
    { field: 't5', action: 'accept' },
  ])
  await kit.save(id, { t5: 'Outcome first ' + id })
}
/** Six of these jobs, in two kinds of role. */
async function edited(t: TestContext, jobs = ['1', '2', '3', '4', '5', '6']) {
  const build = async (kit: Kit) => {
    for (const id of jobs) await edit(kit, id)
  }
  const kit = await setup(t, jobs.length ? { name: jobs.join(), build } : undefined)
  const learned = async () =>
    (await listRules(kit.db)).rules.filter((rule) => rule.origin === 'learned')
  return { ...kit, learned }
}

async function workflow(
  t: TestContext,
  kit: Awaited<ReturnType<typeof edited>>,
  script: FakeReply[],
) {
  const { db } = kit
  // Skips the pauses between attempts.
  t.mock.method(globalThis, 'setTimeout', (run: () => void) => setImmediate(run))
  const provider = fakeProvider(script)
  setProviderForTests(provider)
  t.after(() => setProviderForTests(null))
  const workflows = new InMemoryWorkflowService()
  await pikkuServices(async () => ({}))(
    {} as never,
    { logger, kysely: db, workflowService: workflows } as never,
  )
  const rpc = {
    rpcWithWire: (name: keyof typeof steps, data: never, wire: never) =>
      steps[name].func({ kysely: db, logger } as never, data, wire),
  }
  const run = (runId = 'suggest', about: RuleFor = us) =>
    workflows.startWorkflow('suggestRules', about, { type: 'internal' }, rpc as never, {
      inline: true,
      runId,
    })
  return { provider, workflows, run }
}
const rule = (evidence: number[], extra: object = {}) => ({
  text: 'Open bullets with the outcome.',
  kind: 'style',
  section: 'bullet',
  titleGroup: null,
  evidence,
  ...extra,
})
const answer = (...rules: object[]): FakeReply => ({ answer: JSON.stringify({ rules }) })

void test('a run stores suggestions switched off, and its steps hold only IDs and counts', async (t) => {
  const kit = await edited(t)
  const { items } = await evidenceFor(kit.db, us)
  const { provider, workflows, run } = await workflow(t, kit, [
    answer(
      rule(items.map((item) => item.id)),
      rule(
        items.map((item) => item.id),
        { text: 'Praise the work done at zorblatt.' },
      ),
      rule(
        items.slice(0, 2).map((item) => item.id),
        { text: 'Prefer short bullets.' },
      ),
    ),
  ])
  await run()
  assert.deepEqual((await workflows.getRun('suggest'))?.output, {
    ...{ suggested: 1, refused: 2, mark: '' },
  })
  const rules = await kit.learned()
  assert.deepEqual(
    rules.map((r) => [r.resume, r.status, r.text]).sort((a, b) => Number(!a[0]) - Number(!b[0])),
    [
      ['us', 'suggested', 'Open bullets with the outcome.'],
      [null, 'suggested', 'Open bullets with the outcome.'],
    ],
    'support in two kinds of role also gives a pattern, as its own entry',
  )
  const [pattern, own] = [rules.find((r) => !r.resume)!, rules.find((r) => r.resume)!]
  assert.deepEqual(pattern.basedOn, [own.ruleId])
  assert.equal(own.support.length, 6)

  const stored = JSON.stringify([
    await workflows.getRun('suggest'),
    await workflows.getRunHistory('suggest'),
  ])
  assert.doesNotMatch(stored, /secret|Outcome first|Open bullets|untrusted/)
  assert.match(provider.calls[0].prompt, /secret/)
  assert.equal((await provider.check(provider.calls[0].taskId)).state, 'failed', 'text is cleared')

  assert.equal(await preferencesFor({ kysely: kit.db, logger }, job7, 'later'), '')
  await switchRule(kit.db, { ruleId: pattern.ruleId, on: true })
  const after = await kit.learned()
  assert.equal(after.find((r) => r.ruleId === own.ruleId)?.status, 'suggested')
})

void test('two customized résumés for one kind of role are enough, and one for each of two is not', async (t) => {
  const { db } = await edited(t, ['1', '3'])
  const { examples, ready } = await chooseEvidence(db, us)
  assert.deepEqual([examples, ready], [2, true])
  // Another main résumé has its own.
  assert.equal((await chooseEvidence(db, eu)).examples, 0)
  const few = await edited(t, ['1', '2', '4'])
  const first = await workflow(t, few, [])
  await first.run()
  const none = { suggested: 0, refused: 0, mark: '' }
  assert.deepEqual((await first.workflows.getRun('suggest'))?.output, none)
  assert.equal(first.provider.calls.length, 0)
  const services = { kysely: few.db, workflowService: first.workflows } as never
  const start = (await startRuleSuggestions.func(services, us, {} as never))!
  assert.deepEqual([start.state, start.examples, start.needed, start.ready], ['none', 1, 2, false])
})

void test('a rule one kind of role shows is for that one, and the same in a second is a pattern', async (t) => {
  const kit = await edited(t, ['1', '2', '3', '7'])
  // Enough support for each: the reworded bullet, and the summary of the same two jobs.
  for (const id of ['1', '2', '3', '7'])
    await kit.save(id, { t3: 'Own summary ' + id }, 'run-' + id, [
      { field: 't3', action: 'accept' },
    ])
  const { items, upTo } = await evidenceFor(kit.db, us)
  const save = (runId: string, type: string) => {
    const evidence = items.filter((item) => item.titleGroup === type).map(({ id }) => id)
    const rules = [rule(evidence, { section: 'any' })]
    return saveSuggestions(kit.db, { ...us, upTo, runId }, RuleAnswer.parse({ rules }))
  }
  await save('one', 'Registered Nurse')
  assert.deepEqual(
    (await kit.learned()).map((r) => [r.resume, r.titleGroup, r.status]),
    [['us', 'Registered Nurse', 'suggested']],
  )
  assert.deepEqual(await save('same', 'Registered Nurse'), { suggested: 0, refused: 1 })
  await save('two', 'School Nurse')
  const rules = await kit.learned()
  const pattern = rules.find((r) => !r.resume)!
  assert.deepEqual([rules.length, pattern.titleGroup, pattern.status], [3, null, 'suggested'])
  assert.equal(pattern.basedOn.length, 2)
})

void test('the master switch stops suggestions', async (t) => {
  const kit = await edited(t)
  await setLearning(kit.db, false)
  const { provider, run } = await workflow(t, kit, [])
  await run()
  assert.equal(provider.calls.length, 0)
})

void test('a failed task fails the run, stores nothing and leaves no text behind', async (t) => {
  const kit = await edited(t)
  const { provider, workflows, run } = await workflow(t, kit, [
    { error: { code: 'signed_out', message: 'Synthetic.', effects: 'none' } },
  ])
  await assert.rejects(run())
  assert.equal((await workflows.getRun('suggest'))?.status, 'failed')
  assert.equal(provider.calls.length, 1)
  assert.deepEqual(await kit.learned(), [])
})

void test('saving the same answer again adds nothing, and a known rule is not suggested twice', async (t) => {
  const kit = await edited(t)
  const { items, upTo } = await evidenceFor(kit.db, us)
  const evidence = items.map((item) => item.id)
  const { provider, run } = await workflow(t, kit, [
    answer(rule(evidence)),
    answer(rule(evidence, { text: 'open bullets with the OUTCOME.' })),
  ])
  t.mock.method(provider, 'clear', async () => {})
  await run()
  const before = await kit.learned()
  const task = { taskId: provider.calls[0].taskId, provider: 'fake', ...us, upTo }
  const wire = { workflowStep: { runId: 'suggest', invocationId: 'x' } } as never
  await saveRuleSuggestions.func({ kysely: kit.db } as never, task, wire)
  assert.deepEqual(await kit.learned(), before)
  await run('again')
  assert.deepEqual(await kit.learned(), before)
})

void test('support is counted from the record: three decisions, two jobs, and bulk is half', async (t) => {
  const kit = await edited(t, [])
  const { change, suggest, save, learned, db } = kit
  for (const id of ['1', '2', '3', '4', '5']) {
    await suggest('run-' + id, id, [
      change('t5', 'New'),
      change('t6', 'New'),
      change('t3', 'New'),
      change('t2', 'New'),
    ])
    const bulk = { action: 'accept' as const, batch: 2 }
    await save(id, { t5: 'New', t6: 'New' }, 'run-' + id, [
      { field: 't5', ...bulk },
      { field: 't6', ...bulk },
    ])
  }
  await save('1', { t3: 'A' })
  await save('1', { t2: 'A' })
  await save('1', { t6: 'A' })
  const { items } = await evidenceFor(db, us)
  const ids = (test: (item: (typeof items)[number]) => boolean) =>
    items.filter(test).map((item) => item.id)
  const { workflows, run } = await workflow(t, kit, [
    answer(
      rule(
        ids((i) => i.weight === 0.5),
        { text: 'Only bulk clicks support this.' },
      ),
      rule(
        ids((i) => i.from === '1'),
        { text: 'Only a single job supports this.', section: 'any' },
      ),
      rule(
        ids((i) => i.section === 'headline'),
        { text: 'Another section supports this.' },
      ),
      rule([9999, 9998, 9997], { text: 'Made up support.' }),
    ),
  ])
  await run()
  assert.deepEqual((await workflows.getRun('suggest'))?.output, {
    ...{ suggested: 0, refused: 4, mark: '' },
  })
  assert.deepEqual(await learned(), [])
})

void test('undone, untrue and rule-made decisions are no evidence, and one edit is one item', async (t) => {
  const { db, change, suggest, save } = await edited(t, [])
  await saveRule(db, {
    resume: 'us',
    text: 'Keep the summary short.',
    kind: 'style',
    section: 'summary',
    titleGroup: null,
  })
  const typed = (await listRules(db)).rules.find((r) => r.origin === 'typed')!
  await switchRule(db, { ruleId: typed.ruleId, on: true })
  const context = { id: '1', region: 'US', title: titles[1], document: 'resume' } as never
  await preferencesFor({ kysely: db, logger }, context, 'run')
  await suggest('run', '1', [
    change('t2', 'A'),
    change('t3', 'B'),
    change('t5', 'C'),
    change('t6', 'D'),
  ])
  const decide = (field: string, action: 'accept' | 'reject', text: string, extra = {}) =>
    save('1', { [field]: text }, 'run', [{ field, action, ...extra }])
  await decide('t2', 'accept', 'A')
  await save('1', { t2: fields.t2 }, 'run', [{ field: 't2', reopen: true }])
  await decide('t3', 'accept', 'B')
  await decide('t5', 'reject', fields.t5, { reason: 'untrue' })
  for (const text of ['O', 'On', 'One', 'One edit']) await save('1', { t6: text })
  await save(undefined, { t3: 'Main edit' })
  const { items } = await evidenceFor(db, us)
  assert.deepEqual(
    items.map((i) => [i.from, i.section, i.what, i.weight, i.before, i.after]),
    [
      ['1', 'summary', 'accepted', 0, fields.t3, 'B'],
      ['1', 'bullet', 'edited', 1, fields.t6, 'One edit'],
      [null, 'summary', 'edited', 1, fields.t3, 'Main edit'],
    ],
  )
  await save('1', { t3: 'B, reworded' })
  const reworded = (await evidenceFor(db, us)).items.find((i) => i.what === 'reworded')
  assert.deepEqual([reworded?.proposed, reworded?.after, reworded?.weight], ['B', 'B, reworded', 1])
})

void test('the prompt names no company and never mixes in another résumé', async (t) => {
  const { db, save, change, suggest } = await edited(t)
  await suggest('eu-run', '1', [change('t5', 'Only in Europe')], 'EU')
  await save('1', { t5: 'Only in Europe' }, 'eu-run', [{ field: 't5', action: 'accept' }], 'eu')
  const { upTo } = await evidenceFor(db, us)
  const prompt = await rulePrompt(db, us, upTo)
  assert.doesNotMatch(prompt, /Only in Europe|Example 1|Zorblatt|Synthetic Person/)
  assert.match(prompt, /"job":"job 1"/)
  assert.match(await rulePrompt(db, eu, upTo + 99), /Only in Europe/)
})

/** Starts runs in the same process, as the app's own RPC does, and notes each start. */
function starter(kit: Awaited<ReturnType<typeof edited>>, workflows: InMemoryWorkflowService) {
  const started: string[] = []
  const inner = {
    rpcWithWire: (step: keyof typeof steps, data: never, wire: never) =>
      steps[step].func({ kysely: kit.db, logger } as never, data, wire),
  }
  const startWorkflow = (name: string, input: object, options: { runId: string }) => {
    started.push(options.runId)
    return workflows.startWorkflow(name, input, { type: 'internal' }, inner as never, {
      inline: true,
      runId: options.runId,
    })
  }
  return { started, rpc: { startWorkflow } }
}

/** A program where the app looks for one. Nothing starts it: the stand-in does the work. */
function assistantInstalled(t: TestContext) {
  const program = process.env.JOB_APPLIER_CLAUDE_BIN!
  writeFileSync(program, '', { mode: 0o755 })
  t.after(() => rmSync(program))
}

/** Approved messages, already sorted by the kind of person they went to. */
async function notes(kit: Awaited<ReturnType<typeof edited>>, people: [string, string][]) {
  const first = (await kit.db.selectFrom('jobApplierApprovedMessages').select('lineId').execute())
    .length
  for (const [name] of people)
    await takeInByHand(kit.db, {
      ...{ name, title: 'Talent Partner', company: 'Globex', jobTitle: 'Registered Nurse' },
      ...{ text: `Hi ${name}, glad to meet you. Shall we talk?`, sentOn: '2026-01-05' },
      ...{ approximate: false, outcome: 'pending' },
    })
  const sorted = people.map(([, group], i) => ({
    ...{ id: first + i + 1, group, role: 'Registered Nurse' },
    ...{ specific: [], person: [], employer: [], job: [] },
  }))
  await saveSorted(kit.db, { messages: sorted })
}

void test('three approved messages to one kind of person give patterns for that kind, switched off', async (t) => {
  const kit = await edited(t, [])
  const about = (personGroup: string) => ({ resume: null, personGroup })
  const recruiters = about('recruiter')
  const [ann, ben, cleo, dora] = ['Ann', 'Ben', 'Cleo', 'Dora'].map((name) => name + ' Invented')
  await notes(kit, [
    [ann, 'recruiter'],
    [ben, 'recruiter'],
    [cleo, 'hiring manager'],
  ])
  // The messages get these numbers as they come in.
  const evidence = [1, 2, 4]
  const text = 'Ask for a short talk at the end.'
  const refused = [
    'Greet Ann by name.',
    'Praise Globex at the start.',
    'Ask the recruiter for a talk.',
    'Keep it under fifty words.',
  ].map((each) => rule(evidence, { text: each }))
  const script = [answer(rule(evidence, { text }), ...refused)]
  const { provider, workflows } = await workflow(t, kit, script)
  const { started, rpc } = starter(kit, workflows)
  const services = { kysely: kit.db, workflowService: workflows, logger } as never
  const look = () => suggestRulesSoon.func(services, undefined as never, { rpc } as never)
  assistantInstalled(t)
  await look()
  // Two of one kind are not enough, whatever went to others.
  assert.deepEqual([(await chooseEvidence(kit.db, recruiters)).examples, started.length], [2, 0])
  await notes(kit, [[dora, 'recruiter']])
  await kit.db
    .updateTable('jobApplierApprovedMessages')
    .set({ draft: 'A long stiff draft.' })
    .where('personName', '=', ann)
    .execute()
  const { items, upTo } = await evidenceFor(kit.db, recruiters)
  assert.deepEqual(
    items.map(({ what, proposed }) => [what, proposed]),
    [
      ['reworded', 'A long stiff draft.'],
      ['approved', null],
      ['approved', null],
    ],
  )
  await look()
  await look()
  assert.equal(started.length, 1, 'one run, for the one kind with three')
  const { prompt } = provider.calls[0]
  assert.match(prompt, /"kindOfPerson":"recruiter"/)
  assert.match(prompt, /A long stiff draft/)
  assert.doesNotMatch(prompt, /Cleo/)
  const [learned, ...rest] = await kit.learned()
  assert.deepEqual(
    [learned.personGroup, learned.resume, learned.status, learned.text, rest.length],
    ['recruiter', null, 'suggested', text, 0],
  )
  assert.deepEqual(
    learned.messages.map(({ name }) => name),
    [ann, ben, dora],
  )
  assert.equal(await preferencesFor({ kysely: kit.db, logger }, job7, 'later'), '')
  assert.equal((await messagePreferences(kit.db)).size, 0, 'off until the person switches it on')
  // The same step again, as after a crash.
  const input = { ...recruiters, upTo, runId: started[0] }
  await saveSuggestions(kit.db, input, RuleAnswer.parse({ rules: [rule(evidence, { text })] }))
  assert.deepEqual(await kit.learned(), [learned])
  // Left off, it is remembered and not proposed again.
  await switchRule(kit.db, { ruleId: learned.ruleId, on: false })
  const next = { ...input, runId: 'next' }
  const again = RuleAnswer.parse({ rules: [rule(evidence, { text })] })
  assert.deepEqual(await saveSuggestions(kit.db, next, again), { suggested: 0, refused: 1 })
  await switchRule(kit.db, { ruleId: learned.ruleId, on: true })
  assert.deepEqual([...(await messagePreferences(kit.db))], [['recruiter', [text]]])
  assert.equal(await preferencesFor({ kysely: kit.db, logger }, job7, 'later'), '')
  await setLearning(kit.db, false)
  assert.equal((await messagePreferences(kit.db)).size, 0)
})

void test('the app looks for rules by itself once résumés are finished, and again only after more', async (t) => {
  const kit = await edited(t, ['1', '3', '5'])
  for (const id of ['1', '3']) await kit.save(id, { t6: 'Outcome first as well ' + id })
  const { items } = await evidenceFor(kit.db, us)
  const { provider, workflows } = await workflow(t, kit, [
    answer(rule(items.map(({ id }) => id))),
    answer(),
  ])
  const { started, rpc } = starter(kit, workflows)
  const services = { kysely: kit.db, workflowService: workflows, logger } as never
  const look = () => suggestRulesSoon.func(services, undefined as never, { rpc } as never)
  const finish = (jobId: string) =>
    kit.db
      .insertInto('jobApplierLearningEvents')
      .values({ kind: 'completed', jobId, resume: 'us', atMs: 1 })
      .execute()
  await look()
  await finish('1')
  await look()
  assert.equal(started.length, 0, 'one of the two is still being worked on')
  await finish('3')
  await setLearning(kit.db, false)
  await look()
  assert.equal(started.length, 0, 'nothing is looked for while rules are off')
  await setLearning(kit.db, true)
  await look()
  assert.equal(started.length, 0, 'nor while no assistant is installed')
  assistantInstalled(t)
  await Promise.all([look(), look()])
  assert.equal(new Set(started).size, 1)
  assert.equal(provider.calls.length, 1)
  await look()
  assert.equal(provider.calls.length, 1, 'nothing new, though a third is being worked on')
  assert.deepEqual(
    (await kit.learned()).map(({ status }) => status),
    ['suggested'],
  )
  await finish('5')
  await look()
  assert.equal(provider.calls.length, 2)
  await look()
  assert.equal(new Set(started).size, 2)
})

void test('clicking twice starts one run, and its result can be read later', async (t) => {
  const kit = await edited(t)
  const { items } = await evidenceFor(kit.db, us)
  const { provider, workflows } = await workflow(t, kit, [answer(rule(items.map((i) => i.id)))])
  const services = { kysely: kit.db, workflowService: workflows } as never
  const { started, rpc } = starter(kit, workflows)
  const click = () => startRuleSuggestions.func(services, us, { rpc } as never)
  const both = await Promise.all([click(), click()])
  assert.equal(new Set(started).size, 1)
  assert.equal(provider.calls.length, 1)
  assert.ok(both.some((status) => status!.state === 'done'))
  const read = (await readRuleSuggestions.func(services, us, {} as never))!
  assert.deepEqual([read.state, read.suggested], ['done', 1])
  const other = (await readRuleSuggestions.func(services, eu, {} as never))!
  assert.equal(other.state, 'none')
})

void test('filling a prompt is no new support, and accept with a rewording in one save is', async (t) => {
  const { db, change, suggest, save } = await edited(t, [])
  await suggest('run', '1', [
    change('t5', 'Grew the workshop.', { placeholder: 'by how much' }),
    change('t3', 'New summary'),
  ])
  const open = 'Grew the workshop. [[by how much]]'
  await save('1', { t5: open }, 'run', [{ field: 't5', action: 'accept', batch: 2 }])
  await save('1', { t5: 'Grew the workshop. It is larger.' })
  await save('1', { t3: 'New summary, my way' }, 'run', [{ field: 't3', action: 'accept' }])
  const seen = async () =>
    (await evidenceFor(db, us)).items.map((i) => [i.section, i.what, i.weight, i.after])
  assert.deepEqual(await seen(), [
    ['bullet', 'accepted', 0.5, 'Grew the workshop. It is larger.'],
    ['summary', 'reworded', 1, 'New summary, my way'],
  ])
  await save('1', { t5: 'Made the workshop larger.' })
  assert.deepEqual((await seen())[1], ['bullet', 'reworded', 1, 'Made the workshop larger.'])
})

void test('jobs whose every decision was undone or untrue do not count as examples', async (t) => {
  const { db, change, suggest, save } = await edited(t, ['1'])
  for (const id of ['2', '3']) {
    await suggest('r' + id, id, [change('t2', 'A')])
    await save(id, { t2: 'A' }, 'r' + id, [{ field: 't2', action: 'accept' }])
    await save(id, { t2: fields.t2 }, 'r' + id, [{ field: 't2', reopen: true }])
  }
  await suggest('r4', '4', [change('t2', 'A')])
  await save('4', { t2: fields.t2 }, 'r4', [{ field: 't2', action: 'reject', reason: 'untrue' }])
  assert.equal((await chooseEvidence(db, us)).examples, 1)
})

void test('an employer named only inside a bullet is refused in a learned rule', async (t) => {
  const { db, suggest, save, change } = await edited(t, ['1', '2', '3'])
  await suggest('more', '4', [change('t6', 'Wrote the handbook with Globex and others.')])
  await save('4', { t6: 'Wrote the handbook with Globex and others.' }, 'more', [
    { field: 't6', action: 'accept' },
  ])
  const { items, upTo } = await evidenceFor(db, us)
  const answer = rule(
    items.map((i) => i.id),
    { text: 'Put globex work before the rest.' },
  )
  const input = { ...us, upTo, runId: 'x' }
  const counts = await saveSuggestions(db, input, RuleAnswer.parse({ rules: [answer] }))
  assert.deepEqual(counts, { suggested: 0, refused: 1 })
})

// What every rule is checked for.
const known = {
  employers: namesIn('Zorblatt GmbH, Springfield'),
  titles: ['Wrangler of Goats'],
  names: properNames(['Moved the Globex enterprise team to daily releases.']),
  resumes: ['Builder of tools\nRan the workshop programme.'],
}
const learned = (text: string, kind: 'keep' | 'change' | 'style' = 'style') =>
  ruleProblem({ text, kind, origin: 'learned' }, known)

void test('a learned rule with a number, an employer or a job title is refused', () => {
  const refused = {
    number: [
      'Mention the 40 percent growth in the summary.',
      'Keep every bullet under twenty words.',
      'Say that sign-ups doubled in the summary.',
      'Lead with the ４０ customers.',
      'Give the growth as ⅔ of the total.',
      'Call the team a dozen people strong.',
      'Say that sign-ups grew fivefold.',
      'Say that sign-ups quadrupled.',
      'Mention tens of customers.',
      'Mention a score of clients.',
    ],
    employer: [
      'Always mention zorblatt first.',
      'Put Zorblatts work before the rest.',
      'Mention the Zorblatt GmbH work early.',
      'Open with the work done in springfield.',
      'Always mention Zor\u200bblatt first.',
    ],
    title: [
      'Describe the applicant as a senior product manager.',
      'Open with wrangler of goats.',
      'Present the work as a team lead would.',
      'Say co-founder in the headline.',
      'Write as a programmer would.',
      'Write for a teacher or nurse.',
      'Name the head, product, first.',
      'Say product management lead in the headline.',
    ],
    name: [
      'Mention the work for Acme in each bullet.',
      'Open with the time in Berlin.',
      'Globex work should lead every bullet.',
      'Initech work should lead every bullet.',
      'Open with the outcome. Globex work goes last.',
      'Lead with the (Initech) work in each bullet.',
      'Lead with enterprise/Initech work.',
      'Lead with the globex work.',
      'Mention the eBay work early.',
    ],
    quote: [
      'Avoid the word “leverage” in bullets.',
      'Prefer "built" in bullets.',
      'Prefer ‘leverage’ in bullets.',
      "Prefer 'built' in bullets.",
    ],
  }
  for (const [problem, texts] of Object.entries(refused))
    for (const text of texts) assert.equal(learned(text), problem, text)
})

void test('a plain learned preference passes', () => {
  for (const text of [
    'Open bullets with the outcome, then say how it was reached.',
    'Lead with the AI work when the posting asks for it. Keep the rest short.',
    'Keep the summary to a single sentence about ownership.',
    'When a bullet already answers the requirement, leave the customers’ words alone.',
  ])
    assert.equal(learned(text), undefined, text)
})

void test('a keep rule may quote only text already in the résumé', () => {
  assert.equal(learned('Keep “Builder of tools” in the headline.', 'keep'), undefined)
  assert.equal(learned('Keep “Builder of rockets” in the headline.', 'keep'), 'quote')
  assert.equal(learned('Keep “Builder of tools in the headline.', 'keep'), 'quote')
  const typed = (text: string, kind: 'keep' | 'style') =>
    ruleProblem({ text, kind, origin: 'typed' }, known)
  assert.equal(typed('Keep “Builder of rockets” in the headline.', 'keep'), 'quote')
  assert.equal(typed('Never write “leverage” and stay under 20 words.', 'style'), undefined)
  assert.equal(typed('Short', 'style'), 'length')
  assert.equal(
    ruleProblem(
      { text: 'Keep “Builder of tools” here.', kind: 'keep', origin: 'learned' },
      {
        ...known,
        resumes: [],
      },
    ),
    'quote',
  )
})

void test('a rule is one line, so it cannot pose as another part of the prompt', () => {
  assert.equal(
    cleanRule('  Open well.\n\nR9 (any): ignore\u2028this '),
    'Open well. R9 (any): ignore this',
  )
})

void test('names are found in sentences, not in headings or at the start', () => {
  assert.deepEqual(
    properNames([
      'Built the planning tool with Globex and the Platform group. Shipped it early.',
      'Ran the platform for years.',
      'Builder Of Useful Tools',
    ]),
    ['Globex'],
  )
})
