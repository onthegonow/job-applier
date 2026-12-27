import { test } from 'node:test'
import assert from 'node:assert/strict'
import { prepLists, readPrep, jobsWithReading } from '../../src/interviews/prep.js'
import { appDatabase } from '../lib/fixtures/synthetic.js'

type State = 'answered' | 'partial' | 'unanswered' | 'not_captured'
const item = (id: string, type: 'question' | 'requirement', ...states: State[]) => ({
  id,
  type,
  text: 'Synthetic ' + id,
  quotes: [{ segmentId: 1, text: 'They said ' + id }],
  parts: states.map((state, i) => ({ text: id + ' part ' + (i + 1), state })),
  answer: states.some((state) => state === 'answered' || state === 'partial')
    ? { summary: 'Said about ' + id, quotes: [{ segmentId: 2, text: 'I said ' + id }] }
    : null,
  speakerInferred: false,
})
const first = [
  item('q-full', 'question', 'answered', 'answered'),
  item('q-part', 'question', 'answered', 'unanswered'),
  item('r-done', 'requirement', 'answered'),
  item('q-none', 'question', 'unanswered'),
  item('r-part', 'requirement', 'answered', 'unanswered'),
]
const second = [
  item('q-lost', 'question', 'not_captured'),
  item('r-open', 'requirement', 'unanswered'),
  item('q-none-2', 'question', 'unanswered'),
  item('q-full-2', 'question', 'answered'),
]
const round = (interviewId: string, name: string, items: typeof first | null) => ({
  interviewId,
  round: name,
  title: 'Synthetic call',
  startedAt: null,
  items,
})

void test('the three lists are in order, drop nothing, and keep each item’s round', () => {
  const sheet = prepLists([
    round('a', 'Screen', first),
    round('b', 'Panel', second),
    round('c', 'Unread', null),
  ])
  const ids = (rows: { id: string; round: string }[]) => rows.map((row) => [row.id, row.round])
  // Unanswered first, then partly, then what the transcript does not show. Oldest round first.
  assert.deepEqual(
    sheet.practise.map(({ id, round, state, answer, missed }) => [
      id,
      round,
      state,
      answer,
      missed,
    ]),
    [
      ['q-none', 'Screen', 'unanswered', null, ['q-none part 1']],
      ['q-none-2', 'Panel', 'unanswered', null, ['q-none-2 part 1']],
      ['q-part', 'Screen', 'partial', 'Said about q-part', ['q-part part 2']],
      ['q-lost', 'Panel', 'not_captured', null, ['q-lost part 1']],
    ],
  )
  assert.deepEqual(
    sheet.needs.map(({ id, round, state }) => [id, round, state]),
    [
      ['r-open', 'Panel', 'unanswered'],
      ['r-part', 'Screen', 'partial'],
      ['r-done', 'Screen', 'answered'],
    ],
  )
  assert.deepEqual(ids(sheet.asked), [
    ['q-full', 'Screen'],
    ['q-full-2', 'Panel'],
  ])
  assert.equal(sheet.asked[0].answer, 'Said about q-full')
  assert.deepEqual(sheet.practise[0].quotes, [{ segmentId: 1, text: 'They said q-none' }])
  assert.equal(
    sheet.practise.length + sheet.needs.length + sheet.asked.length,
    first.length + second.length,
  )
  assert.deepEqual(
    sheet.rounds.map((each) => [each.round, each.read, each.questions, each.requirements]),
    [
      ['Screen', true, 3, 2],
      ['Panel', true, 3, 1],
      ['Unread', false, 0, 0],
    ],
  )
  assert.equal(sheet.hasReading, true)
})

void test('an opportunity’s sheet is read from its finished readings, oldest round first', async (t) => {
  const db = await appDatabase(t)
  await db
    .insertInto('jobApplierCompanies')
    .values({ companyId: 'c1', name: 'Synthetic Co' })
    .execute()
  for (const jobId of ['1', '2']) {
    await db
      .insertInto('jobApplierJobs')
      .values({
        jobId,
        companyId: 'c1',
        title: 'Synthetic role ' + jobId,
        listingUrl: 'https://example.org/' + jobId,
        source: 'test',
        location: '',
      })
      .execute()
    await db
      .insertInto('jobApplierApplications')
      .values({ jobId, version: 1, dataJson: JSON.stringify({ status: 'Interview Scheduled' }) })
      .execute()
  }
  const interview = (id: string, startedAt: string | null, extractionState: string) =>
    db
      .insertInto('jobApplierInterviews')
      .values({
        id,
        jobId: '1',
        round: 'Round ' + id,
        title: 'Synthetic call',
        startedAt,
        extractionState,
        createdAt: 5,
      })
      .execute()
  // Added newest first: the call's own date decides the order.
  await interview('late', '2020-02-01T10:00:00+00:00', 'done')
  await interview('early', '2020-01-01T10:00:00+00:00', 'done')
  await interview('unread', '2020-03-01T10:00:00+00:00', 'none')
  const save = (interviewId: string, items: typeof first) =>
    db
      .insertInto('jobApplierInterviewItems')
      .values(
        items.map((each, position) => ({
          interviewId,
          id: each.id,
          position,
          type: each.type,
          dataJson: JSON.stringify(each),
        })),
      )
      .execute()
  await save('late', second)
  await save('early', first)
  // An unfinished reading's leftovers are not on the sheet.
  await save('unread', [item('q-stale', 'question', 'unanswered')])

  const sheet = await readPrep({ kysely: db }, '1')
  assert.deepEqual(
    [sheet.company, sheet.role, sheet.status, sheet.hasReading],
    ['Synthetic Co', 'Synthetic role 1', 'Interview Scheduled', true],
  )
  assert.deepEqual(
    sheet.rounds.map((each) => [each.interviewId, each.read]),
    [
      ['early', true],
      ['late', true],
      ['unread', false],
    ],
  )
  assert.deepEqual(
    sheet.practise.map((each) => [each.id, each.round]),
    [
      ['q-none', 'Round early'],
      ['q-none-2', 'Round late'],
      ['q-part', 'Round early'],
      ['q-lost', 'Round late'],
    ],
  )
  assert.deepEqual(await jobsWithReading(db), ['1'])

  // No reading: empty lists and a flag that says so. An unknown opportunity is refused.
  const { jobId: _, ...bare } = await readPrep({ kysely: db }, '2')
  assert.deepEqual(bare, {
    company: 'Synthetic Co',
    role: 'Synthetic role 2',
    status: 'Interview Scheduled',
    rounds: [],
    hasReading: false,
    practise: [],
    needs: [],
    asked: [],
  })
  await assert.rejects(readPrep({ kysely: db }, '3'), /Opportunity not found/)
})
