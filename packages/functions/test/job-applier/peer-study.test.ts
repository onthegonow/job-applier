// The store behind Analyze LI Profile. Every person, employer and text is invented.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { sql } from 'kysely'
import {
  decideSuggestion,
  defaultIndustries,
  deleteStudy,
  findStudy,
  listStudies,
  markUnreadable,
  openStudy,
  profileUrl,
  readOwnProfile,
  readStudy,
  saveFound,
  saveOwnProfile,
  saveRead,
  setLearnState,
  setStudyState,
  studiesForPerson,
  unreadProfiles,
  voteProfile,
} from '../../src/job-applier/peer-study.js'
import {
  isAnswered,
  type PeerFound,
  type PeerRead,
} from '../../src/job-applier/peer-study.schemas.js'
import {
  appDatabase,
  applyMigrations,
  migratedFile,
  migrationsBefore,
  openDatabase,
  scratchFile,
} from '../lib/fixtures/synthetic.js'

const link = (n: number) => `https://www.linkedin.com/in/p${n}/`
const found = (n: number): PeerFound => ({
  url: link(n),
  name: `Synthetic Person ${n}`,
  headline: 'Ward Lead',
  location: '',
  company: 'Zorblatt Clinic',
  companySize: '10,001+',
  industry: 'Health care',
})
const read = (n: number): PeerRead => ({
  ...found(n),
  headline: '',
  about: 'Leads an invented ward.',
  experience: [
    {
      title: 'Ward Lead',
      company: 'Zorblatt Clinic',
      dates: '2020',
      location: '',
      description: '',
    },
  ],
  skills: ['Triage'],
  education: [],
  unreadable: ['education'],
  extras: { featured: true, recommendations: null },
})
const start = { role: 'Ward Lead', industries: ['Health care'], origin: 'page' as const }

void test('a profile has one link, however it was written', () => {
  for (const same of [
    link(1).replace('www.', '').replace('/p1/', '/P1'),
    link(1).replace('https://www', 'http://uk') + '?trk=x',
    link(1) + '#about',
  ])
    assert.equal(profileUrl(same), link(1))
  for (const other of ['p1', 'https://www.linkedin.com/feed/', 'https://linkedin.example/in/p1/'])
    assert.equal(profileUrl(other), null)
})

void test('a role has one unfinished study, and a finished one stays beside the next', async (t) => {
  const db = await appDatabase(t)
  const first = await openStudy(db, start, 1)
  assert.equal(await openStudy(db, { ...start, role: '  ward LEAD ' }, 2), first)
  assert.notEqual(await openStudy(db, { ...start, role: 'Ward Clerk' }, 2), first)
  // One that stopped for the person goes on, and waits for nobody meanwhile.
  await setStudyState(db, first, 'needs_person', 'limit')
  assert.deepEqual(await studiesForPerson(db), [{ id: first, state: 'needs_person', runId: null }])
  assert.equal(await openStudy(db, start, 3), first)
  const { state, problem } = (await findStudy(db, first))!
  assert.deepEqual([state, problem], ['finding', null])
  await setStudyState(db, first, 'ready')
  const second = await openStudy(db, start, 4)
  assert.notEqual(second, first)
  assert.equal((await listStudies(db))[0].id, second)
  // The database refuses a second one too.
  await assert.rejects(setStudyState(db, first, 'reading'), /UNIQUE/)
})

void test('a save that runs twice changes nothing, and never touches a vote', async (t) => {
  const db = await appDatabase(t)
  const id = await openStudy(db, start)
  const people = Array.from({ length: 17 }, (_, n) => found(n))
  assert.ok(await saveFound(db, id, people))
  assert.equal((await unreadProfiles(db, id)).length, 15, 'the most one study keeps')
  await saveRead(db, id, [read(0), read(99)])
  await markUnreadable(db, id, [link(0), link(1)])
  await saveOwnProfile(db, id, read(50))
  await voteProfile(db, { studyId: id, url: link(0), vote: 1, note: 'Clear scale' })
  const before = await readStudy(db, id)
  await saveFound(db, id, people)
  await saveRead(db, id, [read(0)])
  await markUnreadable(db, id, [link(0), link(1)])
  const { study, ...after } = await readStudy(db, id)
  assert.deepEqual(after, {
    profiles: before.profiles,
    suggestions: [],
    ownProfile: true,
    waitsFor: null,
  })
  assert.deepEqual(study.counts, { found: 15, read: 1, up: 1, down: 0, picked: 1 })
  const [top] = after.profiles
  assert.deepEqual(
    [top.headline, top.about, top.readState, top.note, top.unreadable, top.extras],
    ['Ward Lead', read(0).about, 'read', 'Clear scale', ['education'], read(0).extras],
  )
  assert.equal((await readOwnProfile(db, id))!.name, 'Synthetic Person 50')
})

void test('votes order the examples, and three that were read allow learning', async (t) => {
  const db = await appDatabase(t)
  const id = await openStudy(db, start)
  await saveFound(db, id, [0, 1, 2, 3, 4].map(found))
  await saveRead(db, id, [1, 3].map(read))
  await setStudyState(db, id, 'ready')
  assert.equal((await studiesForPerson(db)).length, 1)
  const vote = (n: number, value: -1 | 0 | 1, note?: string) =>
    voteProfile(db, { studyId: id, url: link(n), vote: value, note })
  await vote(0, -1)
  assert.deepEqual(await studiesForPerson(db), [], 'one vote is enough')
  await vote(4, 1, 'Short')
  await vote(1, 1)
  assert.equal((await vote(3, 1)).canLearn, false, 'one of the three was not read')
  await saveRead(db, id, [read(4)])
  assert.equal((await findStudy(db, id))!.canLearn, true)
  const order = async () => (await readStudy(db, id)).profiles.map(({ url }) => url)
  assert.deepEqual(await order(), [1, 3, 4, 2, 0].map(link))
  // Without a note the saved one stays. An empty one removes it.
  const note = async () =>
    (await readStudy(db, id)).profiles.find(({ url }) => url === link(4))!.note
  assert.equal((await vote(4, 0)).canLearn, false)
  assert.equal(await note(), 'Short')
  await vote(4, 0, '')
  assert.equal(await note(), '')
  await assert.rejects(vote(9, 1), /not in the study/)
})

void test('a deleted study takes its data along, and a run that goes on saves nothing', async (t) => {
  const db = await appDatabase(t)
  const [id, other] = [
    await openStudy(db, start),
    await openStudy(db, { ...start, role: 'Ward Clerk' }),
  ]
  for (const studyId of [id, other]) {
    await saveFound(db, studyId, [found(0)])
    await db
      .insertInto('jobApplierPeerSuggestions')
      .values({
        id: 'idea-' + studyId,
        studyId,
        target: 'linkedin',
        section: 'about',
        text: 'State the size of the team.',
        wording: null,
        support: 3,
        createdMs: 1,
      })
      .execute()
  }
  assert.equal((await decideSuggestion(db, { id: 'idea-' + id, done: true })).state, 'done')
  assert.equal(await deleteStudy(db, id), true)
  assert.equal(await deleteStudy(db, id), false)
  assert.deepEqual(
    [
      await saveFound(db, id, [found(1)]),
      await saveRead(db, id, [read(0)]),
      await markUnreadable(db, id, [link(0)]),
      await setStudyState(db, id, 'ready'),
      await setLearnState(db, id, 'done'),
    ],
    [false, false, false, false, false],
  )
  await assert.rejects(readStudy(db, id), /deleted/)
  await assert.rejects(decideSuggestion(db, { id: 'idea-' + id, done: true }), /no longer/)
  for (const table of ['jobApplierPeerProfiles', 'jobApplierPeerSuggestions'] as const) {
    const left = await db.selectFrom(table).select('studyId').execute()
    assert.deepEqual(left, [{ studyId: other }], table)
  }
})

void test('suggestions from before keep their words, as an option nobody has chosen', async (t) => {
  const file = scratchFile('.db')
  await migratedFile(file, migrationsBefore('0063'))
  const db = openDatabase(file)
  t.after(() => db.destroy())
  await sql`insert into job_applier_peer_studies
    (id, role, industries_json, size, origin, state, learn_state, created_ms, updated_ms)
    values ('old', 'Ward Lead', '[]', 'largest', 'page', 'ready', 'done', 1, 1)`.execute(db)
  const rows = [
    ['worded', 'linkedin', 'headline', 'Ward Lead | Logistics', 4, 'suggested'],
    ['plain', 'linkedin', 'about', null, 3, 'suggested'],
    ['differs', 'linkedin', 'profile', null, 0, 'suggested'],
    ['unwanted', 'linkedin', 'skills', 'Triage', 2, 'dismissed'],
    ['made', 'linkedin', 'skills', null, 2, 'done'],
    ['rule', 'resume', 'bullet', null, 3, 'suggested'],
  ] as const
  for (const [id, target, section, wording, support, state] of rows)
    await sql`insert into job_applier_peer_suggestions
      (id, study_id, target, section, text, wording, support, state, created_ms)
      values (${id}, 'old', ${target}, ${section}, ${id}, ${wording}, ${support}, ${state}, 1)`.execute(
      db,
    )
  await applyMigrations(file)
  const { suggestions } = await readStudy(db, 'old')
  const words = { kind: 'wording', text: 'Ward Lead | Logistics' }
  const keep = { kind: 'keep', text: '' }
  assert.deepEqual(
    Object.fromEntries(
      suggestions.flatMap((each) =>
        each.target === 'linkedin'
          ? [
              [
                each.id,
                [each.source, each.options, each.recommended, each.choice, isAnswered(each)],
              ],
            ]
          : [],
      ),
    ),
    {
      worded: ['research', [words], 0, null, false],
      plain: ['research', [], null, null, false],
      differs: ['resume', [], null, null, false],
      unwanted: ['research', [{ ...words, text: 'Triage' }, keep], 0, 1, true],
      made: ['research', [], null, null, true],
    },
  )
  assert.equal(suggestions.length, rows.length)
  // Someone who answered has seen the study, so it waits for nobody.
  await saveFound(db, 'old', [found(0)])
  assert.deepEqual(await studiesForPerson(db), [])
})

void test('industries come from the tracked employers', async (t) => {
  const db = await appDatabase(t)
  assert.deepEqual(await defaultIndustries(db), [])
  await db
    .insertInto('jobApplierCompanies')
    .values([
      { companyId: 'a', name: 'Zorblatt Clinic', industry: 'Health care' },
      { companyId: 'b', name: 'Quibble Freight', industry: 'Logistics' },
      { companyId: 'c', name: 'Unknown Works', industry: null },
    ])
    .execute()
  const jobs = ['b', 'b', 'a', 'c'].map((companyId, n) => ({
    jobId: String(n),
    companyId,
    title: 'Ward Lead',
    listingUrl: 'https://jobs.example/' + n,
    source: 'Synthetic',
    location: '',
  }))
  await db.insertInto('jobApplierJobs').values(jobs).execute()
  assert.deepEqual(await defaultIndustries(db), ['Logistics', 'Health care'])
})
