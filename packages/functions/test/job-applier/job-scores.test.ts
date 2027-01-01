// What the person ranked becomes weights, and the weights score new jobs. All data is synthetic.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { claudeApp } from '../../src/providers/adapters/apps.js'
import { setMachineForTests } from '../../src/providers/detect.js'
import { setProviderForTests } from '../../src/providers/registry.js'
import { linkedInSearches } from '../../src/job-applier/job-search.js'
import { readJobSearch, saveJobSearch } from '../../src/job-applier/onboarding.js'
import {
  rankingWeights,
  readStandings,
  saveSearchPriorities,
  triage,
  updateTotals,
} from '../../src/job-applier/search-priorities.js'
import type { SearchPriorities } from '../../src/job-applier/search-priorities.schemas.js'
import {
  readAllTargets,
  readTargets,
  setTitles,
  withoutDeleted,
  writeTargets,
} from '../../src/job-applier/search-targets.js'
import type { SearchTargetsView } from '../../src/job-applier/search-targets.schemas.js'
import type { TrackerData } from '../../src/job-applier/tracker.schemas.js'
import type { Track, Tracks } from '../../src/scoring/tracks.schemas.js'
import type { z } from 'zod'
import { batchesToScore, jobScoresPrompt, saveJobScores } from '../../src/job-applier/job-scores.js'
import { listRules, switchRule } from '../../src/learning/rules.js'
import { pendingChoices, recordChoice, standingChoices } from '../../src/scoring/choices.js'
import { correctChoice, markOf, readingPrompt, saveReading } from '../../src/scoring/readings.js'
import { queueEmployers } from '../../src/scoring/staying.js'
import { order, scores, unstated } from '../lib/fixtures/areas/discovery.js'
import { until } from '../lib/fixtures/until.js'
import { workspace } from '../lib/fixtures/workspace.js'
import { fakeProvider } from '../providers/fake-provider.js'
import { app, mac } from '../providers/setup-machine.test.js'

void test('a ranking gives weights that add up to 100', () => {
  assert.deepEqual(rankingWeights({ order, doesNotMatter: [] }), {
    role: 33,
    salary: 27,
    experienceFit: 20,
    location: 13,
    industry: 7,
    stayingPower: 0,
  })
  // Second and third are tied: 5, 3.5, 3.5, 2 and 1 of 15 points.
  assert.deepEqual(
    rankingWeights({
      order: [['role'], ['location', 'salary'], ['experienceFit'], ['industry']],
      doesNotMatter: [],
    }),
    {
      role: 34,
      location: 23,
      salary: 23,
      experienceFit: 13,
      industry: 7,
      stayingPower: 0,
    },
  )
  assert.deepEqual(
    rankingWeights({
      order: [['salary'], ['role', 'location']],
      doesNotMatter: ['industry', 'experienceFit'],
    }),
    {
      salary: 50,
      role: 25,
      location: 25,
      experienceFit: 0,
      industry: 0,
      stayingPower: 0,
    },
  )
  for (const wrong of [order.slice(1), [...order, ['role' as const]]])
    assert.throws(() => rankingWeights({ order: wrong, doesNotMatter: [] }), /each factor once/)
})

void test('an unknown factor leaves its weight to the others', () => {
  const weights = rankingWeights({ order, doesNotMatter: [] })
  // (33 × 100 + 40 × 50) / 73
  const known = triage({ factors: scores(100, null) }, weights)
  assert.deepEqual([known.total, known.unknown], [72.6, ['salary', 'stayingPower']])
  assert.equal(triage({ factors: scores(null, null, null) }, weights).total, null)
  const none = {
    location: 0,
    role: 0,
    experienceFit: 0,
    industry: 0,
    stayingPower: 0,
  }
  const onlySalary = { ...none, salary: 100 }
  assert.equal(triage({ factors: scores(100, null) }, onlySalary).total, null)
})

void test('nothing that works with the roles ever gets one that is off or deleted', async (t) => {
  const db = await workspace(t)
  const role = (name: string, active?: boolean) => ({ name, titles: ['Head ' + name], active })
  const many = Array.from({ length: 40 }, (_, i) => 'Gone ' + i)
  const deleted = { roles: ['Porter', ...many], titles: ['Night Porter'], industries: many }
  const save = async (roles: ReturnType<typeof role>[], gone?: typeof deleted) =>
    writeTargets(
      db,
      { roles, industries: [{ name: 'Clinics' }], deleted: gone },
      (await readAllTargets(db)).version,
    )
  await saveJobSearch(db, { roles: ['Welder'] })
  // The first role is on, a later one is ranked for another time. Deleted ones fill no limit.
  await save([role('Nurse'), role('Midwife')], deleted)
  assert.deepEqual(
    (await readAllTargets(db)).roles.map(({ active }) => active),
    [true, false],
  )
  const nurse = { name: 'Nurse', titles: ['Head Nurse'] }
  const industries = [{ name: 'Clinics' }]
  assert.deepEqual(await readTargets(db), { roles: [nurse], industries, ranked: true })
  const search = (await readJobSearch(db))!
  assert.deepEqual([search.roles, search.targets], [['Head Nurse'], [nurse]])
  assert.deepEqual(search.industries, ['Clinics'])
  assert.deepEqual(
    linkedInSearches(search).map(({ keywords }) => keywords),
    ['"Head Nurse"'],
  )
  // No suggestion brings a deleted one back, whatever its capitals.
  const idea = (text: string, ...titles: string[]) => ({
    text,
    titles: titles.map((title) => ({ title })),
  })
  const { deleted: kept } = await readAllTargets(db)
  assert.deepEqual(
    withoutDeleted(
      {
        roles: [idea('porter', 'Porter'), idea('Ward', 'night porter', 'Ward Clerk')],
        industries: [{ text: 'gone 1' }, { text: 'Schools' }],
      },
      kept,
    ),
    { roles: [idea('Ward', 'Ward Clerk')], industries: [{ text: 'Schools' }] },
  )
  // Typed again, it is back. Titles saved with the job search leave the rest of the list alone.
  await save([role('Porter'), role('Midwife')])
  assert.deepEqual((await readAllTargets(db)).deleted.roles, many)
  await setTitles(db, ['Welder'])
  assert.deepEqual(
    (await readAllTargets(db)).roles.map(({ name, active }) => [name, active]),
    [
      ['Welder', true],
      ['Midwife', false],
    ],
  )
  await assert.rejects(save([{ ...role('Nurse'), titles: ['Senior'] }]), /level[^]*whole title/)
  // Without any role nothing is searched, and nothing breaks.
  await save([])
  const empty = (await readJobSearch(db))!
  assert.deepEqual([empty.roles, linkedInSearches(empty)], [[], []])
  await saveJobSearch(db, { locations: ['Ohio'] })
})

void test('new jobs are scored once, and new weights only change the totals', async (t) => {
  const { root } = mac(t, { claude: true })
  const { db, run, workflows, pauses } = await app(t)
  setMachineForTests({ env: {}, home: root, exists: (path) => path === claudeApp.paths[0] })
  t.after(() => setMachineForTests(null))
  t.after(() => setProviderForTests(null))
  const answer = (...jobs: object[]) => ({
    answer: JSON.stringify({
      jobs: jobs.map((job) => ({ staying: unstated, ...job })),
    }),
  })
  const first = { jobId: '101', ...scores(100, 0) }
  const provider = fakeProvider([
    answer(
      first,
      { jobId: '102', ...scores(0, null) },
      { jobId: '103', ...scores(70, 70) },
      {
        jobId: '999',
        ...scores(1, 1),
      },
    ),
    answer(first),
    answer({ jobId: '102', ...scores(20, null) }),
    answer({ jobId: '101', ...scores(100, 60) }),
    answer(
      { jobId: '101', ...scores(100, 60), industryTarget: 'Clinics' },
      { jobId: '102', ...scores(20, null), industryTarget: null },
    ),
    {
      from: (prompt) => {
        // The track of a job the person placed is given with it.
        const asked = JSON.parse(prompt.slice(prompt.lastIndexOf('\n{') + 1))
        const [clinics, schools] = (asked.tracks as Track[]).map(({ trackId }) => trackId)
        const place = (
          jobId: string,
          role: number,
          id: string | null,
          also: string | null = null,
        ) => ({
          ...{
            jobId,
            ...scores(role, null),
            staying: unstated,
            track: { id, reason: 'Synthetic fit.', also },
          },
        })
        const all = [
          place('101', 80, clinics, schools),
          place('102', 20, null),
          place('103', 90, clinics),
        ]
        return JSON.stringify({ jobs: all })
      },
    },
    answer({
      ...{ jobId: '101', ...scores(40, null) },
      track: { id: null, reason: 'The person placed it.', also: null },
    }),
    // What the posting does not say is no fact, and neither are its days on site.
    answer(
      {
        ...{
          jobId: '101',
          ...scores(40, null),
          track: { id: null, reason: 'Placed.', also: null },
        },
        stayingPower: { score: 100, reason: 'A clinic that grows.' },
        onsite: '4 days a week',
        staying: {
          role: 'Nurses are needed.',
          business: null,
          facts: [
            { kind: 'level', quote: 'registered  nurse', from: 'posting' },
            { kind: 'size', quote: '200 people', from: 'employer' },
            { kind: 'funding', quote: 'Raised a lot', from: 'employer' },
          ],
        },
      },
      {
        jobId: '102',
        ...scores(20, null),
        track: { id: null, reason: 'None.', also: null },
      },
    ),
  ])
  setProviderForTests(provider)

  await db
    .insertInto('jobApplierCompanies')
    .values({ companyId: 'c', name: 'Zorblatt Clinic' })
    .execute()
  const state = {
    completed: [],
    status: 'New',
    applied: '',
    selected: false,
    notes: '',
    lead: '',
    profile: '',
    message: '',
    requests: [],
    lastAction: '',
  }
  const add = async (jobId: string, title: string, changed = {}) => {
    const listingUrl = `https://www.linkedin.com/jobs/view/${jobId}/`
    await db
      .insertInto('jobApplierJobs')
      .values({ jobId, companyId: 'c', title, listingUrl, source: 'LinkedIn', location: 'Ohio' })
      .execute()
    const dataJson = JSON.stringify({ ...state, ...changed })
    await db.insertInto('jobApplierApplications').values({ jobId, version: 1, dataJson }).execute()
  }
  await saveJobSearch(db, { roles: ['Registered Nurse'], locations: ['Ohio'] })
  await add('101', 'Registered Nurse')
  await add('102', 'Welder')
  await add('103', 'School Nurse', { status: 'Applied', applied: '2026-01-02' })
  const jobs = async () => {
    const { jobs: rows } = (await run('readJobTracker', {})) as z.infer<typeof TrackerData>
    return Object.fromEntries(rows.map((row) => [row.id, row]))
  }
  const save = (input: object) =>
    run('saveSearchPriorities', input) as Promise<z.infer<typeof SearchPriorities>>
  const scored = (count: number) =>
    until('the scores', async () => {
      const { jobs: now } = (await run('readSearchPriorities', {})) as z.infer<
        typeof SearchPriorities
      >
      return now.scored === count && !now.waiting
    })

  // Without priorities nothing is asked, and the list keeps the scores it had.
  assert.deepEqual(await run('startJobScoring', {}), { started: 0 })
  const before = await jobs()
  assert.deepEqual([before['101'].preliminary, before['101'].triage], [true, undefined])

  const preferences = { salary: 'At least 70,000 USD a year' }
  const saved = await save({ ranking: order, preferences })
  assert.equal(saved.weights?.role, 33)
  await scored(3)
  assert.match(provider.calls[0].prompt, /untrusted data[^]*70,000 USD[^]*Zorblatt/)
  assert.doesNotMatch(provider.calls[0].prompt, /"tracks"/)
  const after = await jobs()
  // (33 × 100 + 27 × 0 + 40 × 50) / 100, and without the salary (40 × 50) / 73.
  assert.deepEqual([after['101'].score, after['102'].score], [53, 27.4])
  assert.deepEqual(after['102'].triage?.unknown, ['salary', 'stayingPower'])
  assert.deepEqual(
    [after['101'].preliminary, after['101'].standing.place, after['101'].standing.of],
    [false, 1, 2],
  )
  // One they applied to is judged once, for comparison, and has no place among the open ones.
  assert.deepEqual([after['103'].triage?.total, after['103'].standing.place], [62.0, null])

  // The same jobs again, and other weights: no question is asked.
  assert.deepEqual(await run('startJobScoring', { again: true }), { started: 0 })
  const only = { role: 0, salary: 1, experienceFit: 0, location: 0, industry: 1 }
  const changed = await save({ weights: only })
  assert.deepEqual([changed.weights?.salary, changed.weights?.industry], [1, 1])
  assert.deepEqual([changed.ranking, changed.preferences], [null, preferences])
  const now = await jobs()
  assert.deepEqual([now['101'].score, now['102'].score], [25, 50])
  // Numbers are kept as given, also over 100, and a total stays between 0 and 100.
  const large = { ...only, salary: 150, industry: 450 }
  const over = await save({ weights: large, updatedAt: changed.updatedAt })
  assert.deepEqual(over.weights, { ...large, stayingPower: 0 })
  assert.equal((await jobs())['102'].score, 50)
  // The page changes numbers, and those of a ranking give the totals that the ranking gave.
  const uneven = [['location'], ['industry'], ['role', 'salary'], ['experienceFit']]
  const { weights: numbers } = await save({ ranking: uneven })
  const five = {
    location: 33,
    industry: 27,
    role: 17,
    salary: 17,
    experienceFit: 6,
  }
  assert.deepEqual(numbers, { ...five, stayingPower: 0 })
  const totalsNow = async () => Object.values(await jobs()).map(({ score }) => score)
  const ranked = await totalsNow()
  await save({ weights: numbers })
  assert.deepEqual(await totalsNow(), ranked)
  await assert.rejects(save({ weights: only, updatedAt: 1 }), /changed meanwhile/)
  await assert.rejects(save({ weights: { ...only, salary: 0, industry: 0 } }), /must count/)
  assert.equal(provider.calls.length, 1)

  // Another wish is another question. A job the assistant left out waits until it is asked again.
  await save({ weights: only, preferences: { industry: 'Health care' } })
  await until('the failed run', async () => {
    const runs = await db.selectFrom('workflowRuns').select('workflowRunId').execute()
    const all = await Promise.all(runs.map((row) => workflows.getRun(row.workflowRunId)))
    return all.some((each) => each?.status === 'failed')
  })
  assert.deepEqual(await run('startJobScoring', {}), { started: 0 })
  assert.equal((await jobs())['102'].score, 50, 'the last score stays until there is a new one')
  await run('startJobScoring', { again: true })
  await scored(3)
  assert.equal(provider.calls.length, 3)
  assert.doesNotMatch(provider.calls[2].prompt, /"jobId":"101"/)

  // A change says what caused it, which factors moved and what the score was before.
  const change = async () => {
    const { before, causes, factors } = (await jobs())['101'].triage?.change ?? {}
    return before === undefined ? undefined : { before, causes, factors }
  }
  assert.equal((await jobs())['101'].score, 25)
  const client = { posted: true, client: 'a hospital group', named: false }
  await db
    .updateTable('jobApplierJobs')
    .set({ location: 'Remote, Ohio', postedForJson: JSON.stringify(client) })
    .where('jobId', '=', '101')
    .execute()
  await run('startJobScoring', {})
  await scored(3)
  // Its company turned out to have posted it for somebody else, who is then the employer.
  assert.match(
    provider.calls[3].prompt,
    /"company":null,.*"industry":"",.*"postedBy":"Zorblatt Clinic","client":"a hospital group"/,
  )
  assert.doesNotMatch(provider.calls[2].prompt, /postedBy/)
  const moved = [{ factor: 'salary', before: 0, after: 60 }]
  const facts = { before: 25, causes: ['facts'], factors: moved }
  assert.deepEqual([(await jobs())['101'].score, await change()], [55, facts])
  assert.deepEqual(await run('startJobScoring', {}), { started: 0 })
  assert.deepEqual(await change(), facts, 'it stays until the score changes again')
  await save({ weights: { ...only, industry: 0 } })
  const own = { before: 55, causes: ['weights'], factors: [] }
  assert.deepEqual([(await jobs())['101'].score, await change()], [60, own])

  // Industries are a new question, asked once. Its answer says which of them the employer is in.
  const both = { role: 1, salary: 0, experienceFit: 0, location: 0, industry: 1 }
  await save({ weights: both })
  const wanted = {
    roles: [
      { name: 'Teaching', titles: ['Nurse Educator'], active: true },
      { name: 'Nursing', titles: ['Registered Nurse'], active: true },
    ],
    industries: [{ name: 'Schools' }, { name: 'Clinics' }],
  }
  const rank = async (input: typeof wanted) => {
    const { version } = (await run('readSearchTargets', {})) as SearchTargetsView
    return run('saveSearchTargets', { ...input, version })
  }
  // They change it twice more while the run waits, which makes it wait again. It asks once, with
  // what they had in the end.
  pauses.held = true
  const changing = (await rank({
    ...wanted,
    industries: [{ name: 'Mining' }],
  })) as SearchTargetsView
  assert.equal(changing.scoring, true, 'the page says that scores follow')
  await pauses.reached()
  await rank({ ...wanted, industries: [{ name: 'Fishing' }] })
  await rank(wanted)
  await pauses.next()
  await pauses.reached()
  assert.equal(provider.calls.length, 4, 'it still waits')
  pauses.held = false
  await pauses.next()
  await until('the question', async () => provider.calls.length > 4)
  await scored(3)
  const rounds = await workflows.listRuns({ workflowName: 'scoreChangedSearch' })
  assert.ok(rounds.every(({ status }) => status !== 'failed'))
  const asked = provider.calls.length
  assert.match(provider.calls[asked - 1].prompt, /"industries":\["Clinics","Schools"\]/)
  assert.match(provider.calls[asked - 1].prompt, /Health care/, 'what they said about it stays')
  // Second in the roles: (100 × 0.9 + 50) / 2. The welder is in none. Industries lower nothing.
  const totals = async () => {
    const all = await jobs()
    return [all['101'].score, all['102'].score, all['101'].triage?.factors.role.score]
  }
  assert.deepEqual(await totals(), [70, 34, 90])
  // Another order of one list, or other groups of the same titles, is only arithmetic.
  await rank({ ...wanted, roles: [...wanted.roles].reverse() })
  assert.deepEqual(await totals(), [75, 34, 100])
  await rank({ ...wanted, industries: [...wanted.industries].reverse() })
  assert.deepEqual(await totals(), [70, 34, 90])
  assert.equal(provider.calls.length, asked)

  // Two tracks: the jobs are placed and judged by their goals, and compared inside each.
  const goal = 'Get closer to the patients, in any role that a clinic has for me.'
  await run('saveTrack', { name: 'Clinics', goal, industries: ['Clinics', ' clinics '] })
  await assert.rejects(run('saveTrack', { name: 'clinics', goal }) as Promise<unknown>, /already/)
  const { tracks } = (await run('saveTrack', {
    ...{ name: 'Schools', goal: 'Teach, close to home.', roles: ['Nurse Educator'] },
  })) as z.infer<typeof Tracks>
  assert.deepEqual(tracks[0].industries, ['Clinics'])
  await until('the placing', async () => (await jobs())['101'].standing.track !== null)
  await scored(3)
  const [clinics, schools] = tracks.map(({ trackId }) => trackId)
  const placed = await jobs()
  assert.match(provider.calls[asked].prompt, /any role that a clinic has/)
  // No order of roles in a track: (80 + 50) / 2. The welder is in none, and still counts less.
  assert.deepEqual([placed['101'].score, placed['102'].score], [65, 34])
  const { standing } = placed['101']
  assert.deepEqual(
    [standing.track, standing.also, standing.place, standing.of, placed['103'].standing.track],
    [clinics, schools, 1, 1, clinics],
  )
  assert.deepEqual((await change())?.causes, ['tracks'])

  // The person moves it. That stays, and the job is judged by the goal it is moved to.
  const edit = async (patch: object) =>
    run('changeJobTracker', { jobId: '101', version: (await jobs())['101'].version, patch })
  await assert.rejects(edit({ trackChoice: 'nowhere' }), /no such track/)
  await edit({ trackChoice: schools })
  await until('the new judgement', async () => (await jobs())['101'].score === 45)
  assert.equal(provider.calls.length, asked + 2)
  const { standing: now101, triage: judged } = (await jobs())['101']
  assert.deepEqual(
    [now101.track, now101.chosen, judged?.change?.causes],
    [schools, true, ['moved']],
  )

  // Staying power gets a number beside the others, which stay. Nothing is known of it yet, and a
  // number asks nothing. New facts about the employer do, once it counts.
  const calls = provider.calls.length
  const score = (await jobs())['101'].score
  const six = await save({ weights: { ...both, stayingPower: 2 } })
  assert.deepEqual(six.weights, { ...both, stayingPower: 2 })
  const kept = await save({ weights: both })
  assert.equal(kept.weights?.stayingPower, 2)
  assert.deepEqual([(await jobs())['101'].score, provider.calls.length], [score, calls])
  // The size of a company that only posted the job would say nothing, so it hires for itself again.
  await db.updateTable('jobApplierJobs').set({ postedForJson: null }).execute()
  await db.updateTable('jobApplierCompanies').set({ employees: '200 people' }).execute()
  await run('startJobScoring', {})
  await until('the facts', async () => !!(await jobs())['101'].triage?.staying?.facts.length)
  const { triage: read, score: lasting } = (await jobs())['101']
  assert.deepEqual(
    read?.staying?.facts.map(({ kind }) => kind),
    ['level', 'size'],
  )
  assert.equal(read?.onsite, null)
  // Two facts of three, so two thirds of its weight: (40 + 50 + 4/3 × 100) / (2 + 4/3).
  assert.equal(lasting, 67)
  // At 0 it is shown and counts for nothing, and that is only arithmetic.
  await save({ weights: { ...both, stayingPower: 0 } })
  assert.deepEqual(await run('startJobScoring', {}), { started: 0 })
  assert.equal((await jobs())['101'].score, 45)

  // Each choice keeps how the job stood. Archived, it takes no place.
  await edit({ selected: true })
  const archive = async (reason: 'not_a_fit' | 'unavailable' | null) =>
    run('setTrackerArchive', {
      jobs: [{ jobId: '101', version: (await jobs())['101'].version }],
      reason,
    })
  await archive('not_a_fit')
  assert.equal((await jobs())['101'].standing.place, null)
  await archive('unavailable')
  // Another reason takes the place of the first.
  assert.deepEqual(
    (await standingChoices(db)).map(({ kind }) => kind),
    ['star', 'unavailable'],
  )
  await archive(null)
  const choices = await db.selectFrom('jobApplierJobChoices').selectAll().execute()
  assert.deepEqual(
    choices.map(({ kind, trackId, place, total }) => [kind, trackId, place, total]),
    [
      ['star', schools, 1, 45],
      ['not_a_fit', schools, 1, 45],
      ['unavailable', schools, null, 45],
      ['restore', schools, null, 45],
    ],
  )
  assert.equal(JSON.parse(choices[0].factorsJson!).role.score, 40)
  // The archive was taken back, so only the star counts.
  assert.deepEqual(
    (await standingChoices(db)).map(({ kind }) => kind),
    ['star'],
  )

  // Without the tracks, all jobs are one list again. Undo brings one back with its jobs.
  await run('removeTrack', { trackId: clinics })
  await run('removeTrack', { trackId: schools })
  assert.deepEqual(
    [(await jobs())['101'].standing.track, (await jobs())['101'].standing.of],
    [null, 2],
  )
  await run('removeTrack', { trackId: schools, undo: true })
  assert.equal((await jobs())['101'].standing.track, schools)
})

void test('a few employers at the top are read, once staying power counts', async (t) => {
  const db = await workspace(t)
  const jobs = await db.selectFrom('jobApplierJobs').select(['jobId', 'companyId']).execute()
  await db.updateTable('jobApplierCompanies').set({ website: 'https://zorblatt.example' }).execute()
  await db
    .updateTable('jobApplierCompanies')
    .set({ researchKey: null, researchDue: null, researchedAt: null })
    .execute()
  for (const { jobId } of jobs)
    await db
      .insertInto('jobApplierJobScores')
      .values({ jobId, inputHash: 'x', batch: 'x', factorsJson: JSON.stringify(scores(50, 50)) })
      .onConflict((c) =>
        c.column('jobId').doUpdateSet({ factorsJson: JSON.stringify(scores(50, 50)) }),
      )
      .execute()
  let started = 0
  const runs = {
    listRuns: async () => Array.from({ length: started }, () => ({ createdAt: new Date() })),
  } as unknown as Parameters<typeof queueEmployers>[1]
  const queued = async () => {
    await queueEmployers(db, runs)
    const rows = await db.selectFrom('jobApplierCompanies').select('researchDue').execute()
    return rows.filter(({ researchDue }) => researchDue !== null).length
  }
  const five = { role: 1, salary: 1, experienceFit: 1, location: 1, industry: 1 }
  await saveSearchPriorities(db, { weights: five })
  assert.equal(await queued(), 0, 'it counts for nothing yet')
  await saveSearchPriorities(db, { weights: { ...five, stayingPower: 1 } })
  started = 10
  assert.equal(await queued(), 0, 'enough were read today')
  started = 9
  assert.equal(await queued(), 1)
  assert.equal(await queued(), 1, 'a repeated step adds none')
})

void test('a star raises the jobs like it, and every way back restores their scores', async (t) => {
  const db = await workspace(t)
  const first = await db
    .selectFrom('jobApplierJobs')
    .select(['companyId', 'source'])
    .executeTakeFirstOrThrow()
  const template = await db
    .selectFrom('jobApplierApplications')
    .select('dataJson')
    .executeTakeFirstOrThrow()
  const dataJson = JSON.stringify({
    ...{ ...JSON.parse(template.dataJson), status: 'New', applied: '' },
    ...{ selected: false, hiddenFromTracker: false },
  })
  // Only the jobs below are in the list.
  for (const table of ['jobApplierJobScores', 'jobApplierApplications'] as const)
    await db.deleteFrom(table).execute()
  const ids = ['901', '902', '903', '904', '905', '906']
  await db
    .insertInto('jobApplierJobs')
    .values(
      ids.map((jobId) => ({
        ...{ ...first, jobId, title: 'Gardener', location: 'Uphill' },
        listingUrl: `https://www.linkedin.com/jobs/view/${jobId}/`,
      })),
    )
    .execute()
  await db
    .insertInto('jobApplierApplications')
    .values(ids.map((jobId) => ({ jobId, version: 1, dataJson })))
    .execute()
  const weights = { location: 1, role: 1, salary: 0, experienceFit: 0, industry: 0 }
  await saveSearchPriorities(db, { weights })
  // The place scores 40 everywhere, except where it is right already or not known.
  const places: Record<string, number | null> = { 905: 95, 906: null }
  const placed = (jobId: string) => {
    const score = jobId in places ? places[jobId] : 40
    return { ...scores(80, null), location: { score, reason: 'Uphill.' } }
  }
  const ask = async () => {
    const prompts = []
    for (const batch of await batchesToScore(db))
      prompts.push({ batch, prompt: (await jobScoresPrompt(db, batch, null))?.prompt ?? '' })
    return prompts
  }
  const dataOf = (prompt: string) =>
    JSON.parse(prompt.slice(prompt.lastIndexOf('\n{') + 1)) as {
      jobs: { jobId: string }[]
      learned: { id: string }[]
    }
  for (const { batch, prompt } of await ask())
    await saveJobScores(db, batch, {
      jobs: dataOf(prompt).jobs.map(({ jobId }) => ({
        ...{ jobId, ...placed(jobId), staying: unstated },
      })),
    })
  const score = async (jobId: string) => (await readStandings(db)).get(jobId)?.triage?.total
  assert.deepEqual([await score('901'), await score('902'), await score('905')], [60, 60, 87.5])
  assert.deepEqual(await ask(), [])

  // At the top the score said yes already. Further down there is something to learn.
  const standings = await readStandings(db)
  const choose = async (jobId: string, kind: 'star' | 'unstar') =>
    recordChoice(db, jobId, kind, standings.get(jobId)!)
  const low = '901'
  await choose('905', 'star')
  assert.deepEqual(await pendingChoices(db), [])
  await choose(low, 'star')
  const keyNow = async () => {
    const [choice] = await pendingChoices(db)
    return { choiceId: choice.choiceId, mark: markOf(choice) }
  }
  const key = await keyNow()
  const { choiceId } = key
  const question = (await readingPrompt(db, key))!
  assert.match(question, /"weak":\["location","role"/)
  const text = 'When the work is outside for two weeks a month, a far place is acceptable.'
  const sentence = { factor: 'location' as const, text, against: [] }
  const named = { ...sentence, text: 'When it is in Uphill, the place is acceptable.' }
  const answer = {
    ...{ despite: ['location' as const, 'salary' as const], because: ['outside work'], same: [] },
    sentences: [sentence, named],
  }
  const work = { ...key, taskId: 'task' }
  assert.deepEqual(await saveReading(db, work, answer), { sentences: 1, refused: 1 })
  assert.deepEqual(await saveReading(db, work, answer), { sentences: 0, refused: 0 }, 'once')
  const ruleOf = () =>
    db.selectFrom('jobApplierLearningRules').selectAll().where('factor', 'is not', null).execute()
  const [rule, ...more] = await ruleOf()
  assert.deepEqual([rule.text, rule.status, rule.trackId, more], [text, 'on', null, []])

  // Only the jobs whose place is known and not right yet are asked about it, and only about it.
  const [asked, ...rest] = await ask()
  assert.deepEqual(rest, [])
  const { jobs, learned } = dataOf(asked.prompt)
  const open = jobs.map(({ jobId }) => jobId)
  assert.deepEqual(open.sort(), ['901', '902', '903', '904'])
  assert.doesNotMatch(asked.prompt, /Judge how well/)
  const covered = (jobId: string) => jobId === low || jobId === '904'
  await saveJobScores(db, asked.batch, {
    jobs: jobs.map(({ jobId }) => ({
      jobId,
      sentences: covered(jobId)
        ? [{ id: learned[0].id, covers: true, score: 70, reason: 'Outside.' }]
        : [],
    })),
  })
  const other = open.find((id) => !covered(id))!
  const now = async () => [await score(low), await score('904'), await score(other)]
  assert.deepEqual(await now(), [75, 75, 60])
  const { triage: read } = (await readStandings(db)).get('904')!
  assert.deepEqual(
    [read?.factors.location.score, read?.learned.map((each) => each.text), read?.change?.causes],
    [70, [text], ['choice']],
  )
  assert.deepEqual(await ask(), [], 'a job that it is not about is not asked again')

  // Off and on again is arithmetic.
  const flip = async (on: boolean) => {
    await switchRule(db, { ruleId: rule.ruleId, on })
    await updateTotals(db, 'choice')
  }
  await flip(false)
  assert.deepEqual([await now(), await ask()], [[60, 60, 60], []])
  await flip(true)
  assert.deepEqual([await now(), await ask()], [[75, 75, 60], []])

  // A star on a job that the sentence lifted is no support for it.
  standings.set('904', (await readStandings(db)).get('904')!)
  await choose('904', 'star')
  assert.deepEqual(await pendingChoices(db), [])

  // “Not why” takes it back at once, and their own reason is read anew.
  assert.deepEqual(await correctChoice(db, { choiceId, factors: [], note: '' }), {
    state: 'refused',
  })
  assert.deepEqual([await now(), await pendingChoices(db)], [[60, 60, 60], []])
  await correctChoice(db, { choiceId, factors: ['salary'], note: '' })
  const overtaken = { ...(await keyNow()), taskId: 'overtaken' }
  await correctChoice(db, { choiceId, factors: ['role'], note: 'The garden' })
  const again = await keyNow()
  assert.match((await readingPrompt(db, again))!, /"corrected":\{"factors":\["role"\],"note":"The/)
  const better = 'When the work is in a garden, a far place is acceptable.'
  const corrected = { ...answer, sentences: [{ ...sentence, text: better }] }
  // What was read for a reason they changed since is dropped.
  assert.deepEqual(await saveReading(db, overtaken, answer), { sentences: 0, refused: 0 })
  await saveReading(db, { ...again, taskId: 'second' }, corrected)
  assert.deepEqual(
    (await ruleOf()).map((each) => [each.text, each.status]),
    [[better, 'on']],
  )
  // The star goes, and with it what only it taught.
  await choose(low, 'unstar')
  assert.deepEqual(
    (await ruleOf()).map(({ status }) => status),
    ['off'],
  )
  assert.deepEqual(await ask(), [])

  // “Not a fit” lowers jobs like it, but only once a second job agrees.
  await db.deleteFrom('jobApplierLearningSupport').execute()
  await db.deleteFrom('jobApplierLearningRules').where('factor', 'is not', null).execute()
  const pick = async (jobId: string, kind: 'star' | 'not_a_fit' | 'restore') =>
    recordChoice(db, jobId, kind, (await readStandings(db)).get(jobId)!)
  const first901 = (await readStandings(db)).get('901')!
  await recordChoice(db, '901', 'not_a_fit', {
    ...first901,
    standing: { ...first901.standing, place: 2, of: 6 },
  })
  const no = await keyNow()
  const why = (await readingPrompt(db, no))!
  assert.match(why, /"strong":\["role","exp/)
  assert.match(why, /score lower/)
  const travel = 'When the work means travel every week, the role does not suit me.'
  const lower = {
    ...{ despite: ['role' as const, 'location' as const], because: ['weekly travel'], same: [] },
    sentences: [{ factor: 'role' as const, text: travel, against: [] }],
  }
  await saveReading(db, { ...no, taskId: 'no' }, lower)
  const statuses = async () => (await ruleOf()).map((each) => [each.text, each.status])
  assert.deepEqual(await statuses(), [[travel, 'suggested']])
  assert.deepEqual(await ask(), [], 'a suggestion asks nothing')
  const standing902 = (await readStandings(db)).get('902')!
  const agree = async () => {
    await recordChoice(db, '902', 'not_a_fit', {
      ...standing902,
      standing: { ...standing902.standing, place: 2, of: 6 },
    })
    const second = await keyNow()
    const label = (await ruleOf())[0].ruleId.slice(0, 8)
    assert.match((await readingPrompt(db, second))!, new RegExp(`"label":"${label}"`))
    await saveReading(
      db,
      { ...second, taskId: 'agrees' + second.choiceId },
      { ...lower, sentences: [], same: [label] },
    )
  }
  await agree()
  assert.deepEqual(await statuses(), [[travel, 'on']])
  // Taken back, one job is left, so it waits again.
  await pick('902', 'restore')
  assert.deepEqual(await statuses(), [[travel, 'suggested']])
  await agree()
  assert.deepEqual(await statuses(), [[travel, 'on']])
  for (const { batch, prompt } of await ask()) {
    const data = dataOf(prompt)
    await saveJobScores(db, batch, {
      jobs: data.jobs.map(({ jobId }) => ({
        jobId,
        sentences: [{ id: data.learned[0].id, covers: true, score: 20, reason: 'Travel.' }],
      })),
    })
  }
  assert.equal((await readStandings(db)).get('903')?.triage?.factors.role.score, 20)
  const { effect } = (await listRules(db)).rules.find((each) => each.factor)!
  assert.equal(effect, null, 'no job is starred in the list')
  await db
    .updateTable('jobApplierApplications')
    .set({ dataJson: JSON.stringify({ ...JSON.parse(dataJson), selected: true }) })
    .where('jobId', '=', '903')
    .execute()
  const shown = (await listRules(db)).rules.find((each) => each.factor)!.effect
  assert.equal(shown?.jobs, 1)

  // Two stars on jobs it lowered go against it. One taken off, and it counts again.
  await pick('903', 'star')
  assert.deepEqual(await statuses(), [[travel, 'on']])
  await pick('904', 'star')
  const [contested] = await ruleOf()
  assert.deepEqual([contested.status, contested.contested], ['off', 1])
  assert.equal((await readStandings(db)).get('903')?.triage?.factors.role.score, 80)
  // A later choice about another job is no reason to switch it on again.
  await pick('906', 'not_a_fit')
  assert.equal((await ruleOf())[0].status, 'off')
  await recordChoice(db, '904', 'unstar', (await readStandings(db)).get('904')!)
  const [back] = await ruleOf()
  assert.deepEqual([back.status, back.contested], ['on', 0])
  // Both taken back: nothing is left of it that counts.
  await pick('901', 'restore')
  await pick('902', 'restore')
  assert.ok(!(await statuses()).some(([, status]) => status === 'on'))
})
