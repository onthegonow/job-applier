// A Mac with no Bun, Node, assistant, profile or résumé. All data is synthetic.
import assert from 'node:assert/strict'
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { after, test } from 'node:test'
import { codexTurn } from '../../src/job-applier/codex-client.js'
import { strToU8, zipSync } from 'fflate'
import { sql } from 'kysely'
import { z } from 'zod'
import { letterInputs } from '../../src/job-applier/letters.js'
import { onboardingGuide, prioritiesGuide } from '../../src/job-applier/onboarding-guide.js'
import { linkedInSearches } from '../../src/job-applier/job-search.js'
import { findResumes, readJobSearch } from '../../src/job-applier/onboarding.js'
import { inOrder, readAllTargets } from '../../src/job-applier/search-targets.js'
import type { ActionList } from '../../src/job-applier/action-items.schemas.js'
import type {
  BrowserSetupStep,
  Onboarding,
  ResumeCandidates,
  SearchPrioritiesSaved,
} from '../../src/job-applier/onboarding.schemas.js'
import { comparison, jobRegion, resume, soleRegion } from '../../src/job-applier/drafts.js'
import { draftTask, reviewTask } from '../../src/job-applier/document-model.js'
import { lockedPlan, planLetter, planResume } from '../../src/job-applier/outline.js'
import type { SearchTargetsView } from '../../src/job-applier/search-targets.schemas.js'
import { byWork, ideasPrompt, outdatedIdeas, shown } from '../../src/job-applier/search-ideas.js'
import type { SearchIdeas } from '../../src/job-applier/search-ideas.schemas.js'
import type {
  MainResumeReading,
  ResumeDocument,
} from '../../src/job-applier/resume-reading.schemas.js'
import type { ResumeTree } from '../../src/job-applier/resume-tree.schemas.js'
import { assembleResume, resumeFileStem } from '../../src/job-applier/resumes.js'
import { postingSnapshot } from '../../src/job-applier/requirements.js'
import { refreshOpportunities } from '../../src/job-applier/scout.js'
import { digest, jobApplierPaths, loadJob } from '../../src/job-applier/storage.js'
import { hasEnded } from '../../src/lib/start-once.js'
import { setupState } from '../../src/lib/setup-state.js'
import { setProviderForTests } from '../../src/providers/registry.js'
import { chatGptApp, claudeApp } from '../../src/providers/adapters/apps.js'
import { setMachineForTests } from '../../src/providers/detect.js'
import { readSettings } from '../../src/providers/settings.js'
import { assistantServer } from '../providers/assistant-server.test.js'
import { fakeProvider } from '../providers/fake-provider.js'
import { app, mac } from '../providers/setup-machine.test.js'
import { scores } from './fixtures/areas/discovery.js'
import {
  applyMigrations,
  migratedFile,
  migrationsBefore,
  openDatabase,
  scratchFile,
} from './fixtures/synthetic.js'
import { until } from './fixtures/until.js'

const home = mkdtempSync(join(tmpdir(), 'job applier first run '))
after(() => rmSync(home, { recursive: true, force: true }))

/** A Mac with only these apps. */
const installed = (...files: string[]) =>
  setMachineForTests({ env: {}, home, exists: (path) => files.includes(path) })
after(() => setMachineForTests(null))

const put = (path: string, text = '{}') => {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, text)
}

void test('an empty folder needs everything, and looking creates nothing', () => {
  const root = join(home, 'Empty Folder')
  mkdirSync(root)
  installed()
  assert.deepEqual(setupState(jobApplierPaths(root)), {
    folder: join(root, 'local'),
    resume: false,
    letterProfile: false,
    scoringProfile: false,
    assistant: false,
  })
  assert.deepEqual(readdirSync(root), [])
})

void test('each file that is added is noticed', () => {
  const root = join(home, 'Added')
  const paths = jobApplierPaths(root)
  put(join(paths.local, 'cv-editor/us-main/template.html'), '<main></main>')
  put(join(paths.local, 'cv-editor/us-main/start.json'))
  put(join(paths.local, 'letter-profile.json'))
  put(join(paths.local, 'profile.json'))
  installed(chatGptApp.paths[0])
  assert.deepEqual(setupState(paths), {
    folder: paths.local,
    resume: true,
    letterProfile: true,
    scoringProfile: true,
    assistant: true,
  })
})

void test('a job without its posting or its saved page is answered as missing, not as a failure', async (t) => {
  const { root, access, close } = await assistantServer()
  t.after(close)
  const versions = [{ path: 'archive/44/0001-a.html', saved: '2026-01-01' }]
  put(
    join(root, 'outputs/opportunity-scout/jobs.json'),
    JSON.stringify({ 44: { company: 'Example', title: 'Nurse', url: '', versions } }),
  )
  const headers = { Origin: new URL(access.url).origin, 'Content-Type': 'application/json' }
  for (const [path, init, why = /posting was not found/] of [
    [
      '/editor/getJobArchive',
      { method: 'POST', body: '{"id":"44"}' },
      /saved posting is missing or damaged/,
    ],
    ['/editor/getJobArchive', { method: 'POST', body: '{"id":"43"}' }],
    ['/job-applier/requirements/43', {}],
    [
      '/assistant/tools/call',
      { method: 'POST', body: '{"name":"readResumePlan","input":{"id":"43","region":"US"}}' },
    ],
  ] as const) {
    const answer = await fetch(access.url + path, { ...init, headers })
    assert.equal(answer.status, 410, path)
    assert.match(((await answer.json()) as { message: string }).message, why)
  }
})

void test('a first posting is saved before any setup, and its review uses the saved search', () => {
  const paths = jobApplierPaths(join(home, 'First Posting'))
  const text = 'Work on software. '.repeat(25)
  const posting = {
    title: 'Product Lead',
    header: 'Example\nProduct Lead\nCity · 2 days ago\nApply',
    url: 'https://www.linkedin.com/jobs/view/123456/',
    body: 'About the job\n' + text,
    html: '<h2>About the job</h2><p>' + text + '</p>',
  }
  const [job] = refreshOpportunities([posting], {}, paths)
  assert.equal(job.score, null)
  const review = {
    fit: 4,
    tags: ['Robotics'],
    market: 'Pennsylvania',
    age: 'Today',
    location: 'City',
    mode: 'Hybrid',
    reason: 'Matches enterprise work',
    check: 'Confirm availability',
  }
  const save = (locations: string[] | null, reviews = {}) =>
    refreshOpportunities(
      [posting],
      reviews,
      paths,
      undefined,
      undefined,
      locations && {
        roles: ['Chief of Staff'],
        targets: [{ name: 'Chief of Staff', titles: ['Chief of Staff'] }],
        industries: [],
        locations,
        workplaces: [],
        keywords: [],
        exclude: [],
        queries: [],
      },
    )[0].score
  assert.throws(() => save(null, { 123456: review }), /Save the job search first/)
  assert.throws(() => save(['Ohio'], { 123456: review }), /market/)
  assert.equal(save(['Pennsylvania'], { 123456: review }), 76)
  // A later change of place leaves saved reviews readable.
  assert.equal(save(['Ohio']), 56)
})

type State = z.infer<typeof Onboarding>

// A whole setup, with both sides of the conversation, is in job-applier/onboarding-sim.test.ts.
void test('setup refuses what is wrong, and every answer can be changed', async (t) => {
  const person = join(home, 'Person')
  const old = join(person, 'Documents/Work/Résumé 2024.pdf'.normalize('NFD'))
  const latest = join(person, 'Downloads/Sam_Example_CV.md')
  put(old, '%PDF-1.4 synthetic')
  put(latest, '# Sam Example\nChief of staff, synthetic')
  utimesSync(old, 1_700_000_000, 1_700_000_000)
  for (const other of ['Documents/cvs-receipt.pdf', 'Documents/resume.app/resume.pdf', 'cv.pdf'])
    put(join(person, other), '%PDF-')

  const { db, content, access, close } = await assistantServer()
  t.after(close)
  // One assistant on this Mac, so it is in use without a question.
  setMachineForTests({ env: {}, home: person, exists: (path) => path === claudeApp.paths[0] })
  const call = async (name: string, input: unknown = {}) => {
    const response = await fetch(access.url + '/assistant/tools/call', {
      method: 'POST',
      headers: { Origin: new URL(access.url).origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, input }),
    })
    return (await response.json()) as { result?: unknown; message?: string }
  }
  const tool = async <T = State>(name: string, input?: unknown) => {
    const { result, message } = await call(name, input)
    assert.ok(result, message ?? name)
    return result as T
  }

  // A copy that tracked jobs before there was a setup still needs a résumé.
  await db.insertInto('jobApplierOnboarding').values({ id: 1, completedMs: 1 }).execute()
  const tracked = await tool('readOnboarding')
  assert.deepEqual([tracked.next, tracked.complete], ['resume', false])
  assert.match(tracked.guide!, /Search only after a yes[^]*findResumes[^]*more than one main/)
  await db.deleteFrom('jobApplierOnboarding').execute()

  assert.match((await call('finishOnboarding')).message!, /main résumé first/)
  // A PDF in the app's own naming is a résumé too.
  const exported = join(person, 'Documents/Sam-Example-US.pdf')
  put(exported, '%PDF-')
  utimesSync(exported, 1_600_000_000, 1_600_000_000)
  const found = await tool<z.infer<typeof ResumeCandidates>>('findResumes')
  assert.deepEqual(
    found.files.map(({ path }) => path),
    [latest, old, exported],
  )
  assert.equal(found.note, null)

  // "No, not that one" and "yes, this one".
  for (const [input, refusal] of [
    [{}, /only one/],
    [{ path: latest, text: 'both' }, /only one/],
    [{ path: join(person, 'absent.pdf') }, /at this path/],
    [{ path: join(person, 'notes.pages') }, /Export/],
    [{ upload: { fileKey: 'interviews/x.pdf', name: 'x.pdf' } }, /Upload/],
  ] as const)
    assert.match((await call('saveMainResume', input)).message!, refusal)
  await tool('saveMainResume', { path: old })
  let state = await tool('saveMainResume', { path: latest.replace(person, '~') })
  assert.deepEqual([state.next, state.resume?.name], ['search', 'Sam_Example_CV.md'])
  const stored = await content.listFilesByPrefix('files', 'resumes/')
  assert.equal(stored.length, 1, 'the replaced copy is gone')
  assert.equal(readFileSync(old, 'utf8'), '%PDF-1.4 synthetic')
  assert.match((await tool<{ url: string }>('readMainResume')).url, /^http:.*resumes/)

  // A new conversation carries on where this one stopped.
  assert.doesNotMatch(state.guide!, /Greet/)
  assert.match(state.guide!, /describe the job they want in their own words/)
  state = await tool('saveJobSearch', {
    roles: [' Chief of Staff ', 'Chief of Staff'],
    locations: ['Pennsylvania'],
    workplaces: ['hybrid', 'remote'],
    keywords: ['Hospitals'],
    exclude: ['Executive Assistant'],
  })
  assert.deepEqual(state.search?.linkedin, [
    {
      keywords: '"Chief of Staff" NOT "Executive Assistant"',
      location: 'Pennsylvania',
      url: 'https://www.linkedin.com/jobs/search/?keywords=%22Chief+of+Staff%22+NOT+%22Executive+Assistant%22&location=Pennsylvania&f_WT=3%2C2',
    },
    // Remote jobs elsewhere in the country are not listed under the state.
    {
      keywords: '"Chief of Staff" NOT "Executive Assistant"',
      location: 'United States',
      url: 'https://www.linkedin.com/jobs/search/?keywords=%22Chief+of+Staff%22+NOT+%22Executive+Assistant%22&location=United+States&f_WT=2',
    },
  ])
  const places = (locations: string[]) =>
    linkedInSearches({ ...state.search!, locations, workplaces: ['remote'] }).map(
      ({ location }) => location,
    )
  assert.deepEqual(places(['Columbus, OH', 'Berlin, Germany', 'Springfield']), [
    ...['Columbus, OH', 'Berlin, Germany', 'Springfield'],
    ...['United States', 'Germany', null],
  ])
  assert.deepEqual(places(['Ohio', 'USA']), ['Ohio', 'USA'], 'a whole country is enough')
  assert.deepEqual(state.search?.markets, ['Pennsylvania', 'Remote', 'Other'])

  // Setup ends only after the person’s yes to the reading, which this server never makes.
  assert.equal(state.next, 'reading')
  assert.match(state.guide!, /not been read[^]*readResumeAgain/)
  assert.doesNotMatch(state.guide!, /finishOnboarding|first search now/)
  assert.match((await call('finishOnboarding')).message!, /read and approved first/)
  await db.updateTable('jobApplierResumeReading').set({ approvedMs: 1 }).execute()

  // Once the workers have answered, nobody is sent to look for tasks. The words name this app.
  const reading = { ...state, resume: { ...state.resume!, reading: 'reading' as const } }
  const told = (answered: boolean) =>
    onboardingGuide({ ...reading, app: 'Job Applier RC', answered })
  assert.match(told(false)!, /List your waiting tasks/)
  assert.match(told(true)!, /Job Applier RC is checking them[^]*Read this again now/)
  assert.doesNotMatch(told(true)!, /List your waiting tasks/)

  // The ranking is asked for only after the search, and not again once it is saved.
  for (const no of [
    { ...state, priorities: { saved: true, skipped: false } },
    { ...state, priorities: { saved: false, skipped: true } },
    { ...state, search: null, priorities: { saved: false, skipped: false } },
  ])
    assert.equal(prioritiesGuide(no), null)

  // Their own words, kept as given.
  const own = [
    '"chief of staff" OR "head of operations"',
    'https://www.linkedin.com/jobs/search/?x=1',
  ]
  state = await tool('saveJobSearch', {
    roles: ['Chief of Staff'],
    locations: ['Pennsylvania', 'Delaware'],
    queries: own,
  })
  assert.deepEqual(state.search?.queries, own)
  assert.deepEqual(
    state.search?.linkedin.map(({ keywords, location }) => [keywords, location]),
    [
      [own[0], 'Pennsylvania'],
      [own[0], 'Delaware'],
      [own[1], null],
    ],
  )

  // Paper is suggested from the places and theirs to choose. Length is never asked about.
  assert.match(state.guide!, /US and Canada[^]*Do not ask about/)
  assert.deepEqual([state.resume?.paper, state.resume?.maxPages], [null, null])
  assert.match((await call('saveResumePreferences')).message!, /paper size or a length/)
  await tool('saveResumePreferences', { paper: 'letter' })
  state = await tool('saveResumePreferences', { maxPages: 1 })
  assert.deepEqual([state.resume?.paper, state.resume?.maxPages], ['letter', 1])
  assert.match(state.guide!, /paper: Letter\. Résumé length: at most 1 page\./)
  state = await tool('saveResumePreferences', { maxPages: null })
  assert.deepEqual([state.resume?.paper, state.resume?.maxPages], ['letter', null])

  // With a browser that Job Applier can run, one step more: which browser, and its sign-in.
  assert.match(
    (await call('setUpBrowser', { use: 'background' })).message!,
    /Install Google Chrome/,
  )
  const env = { JOB_APPLIER_BROWSER_BIN: 'synthetic' }
  const here = [claudeApp.paths[0], 'synthetic']
  setMachineForTests({ env, home: person, exists: (path) => here.includes(path) })
  state = await tool('readOnboarding')
  assert.deepEqual([state.next, state.browser.use], ['browser', null])
  assert.match(state.guide!, /do not allow automated activity/)
  assert.match((await call('setUpBrowser', { signIn: true })).message!, /own browser first/)
  const chose = await tool<z.infer<typeof BrowserSetupStep>>('setUpBrowser', { use: 'background' })
  state = await tool('readOnboarding')
  assert.deepEqual([chose.use, chose.next, chose.guide], ['background', 'browser', state.guide])
  assert.match(state.guide!, /not signed in to LinkedIn yet/)
  assert.equal((await tool('setUpBrowser', { use: 'person' })).next, 'finish')
  const skipped = await tool<z.infer<typeof SearchPrioritiesSaved>>('saveSearchPriorities', {
    skip: true,
  })
  assert.deepEqual([skipped.skipped, skipped.next], [true, 'finish'])

  state = await tool('finishOnboarding')
  assert.equal(state.complete, true)
  assert.match(state.guide!, /first search now[^]*in the Job Applier window/)
  assert.equal((await tool('readOnboarding')).guide, null, 'it is said once')
})

/** A Word file with one paragraph for each line, and one linked word. */
const word = (lines: string[], link: string) =>
  zipSync({
    'word/document.xml': strToU8(
      `<w:document xmlns:w="w"><w:body>${lines.map((line) => `<w:p><w:pPr><w:tabs><w:tab/></w:tabs></w:pPr><w:r><w:t>${line}</w:t></w:r></w:p>`).join('')}</w:body></w:document>`,
    ),
    'word/_rels/document.xml.rels': strToU8(
      `<Relationships><Relationship Id="1" Target="${link}" TargetMode="External"/></Relationships>`,
    ),
  })

void test('two jobs in a résumé are asked for, reviewed and edited as two entries', async (t) => {
  const { root } = mac(t, { claude: true })
  const { run } = await app(t)
  const job = (title: string, organization: string, dates: string, bullet: string) => ({
    ...{ title, organization, dates, place: '', text: [], bullets: [bullet] },
  })
  const entries = [
    job('Ward Lead', 'Zorblatt Hospital', '2019–2024', 'Ran two wards.'),
    job('Night Nurse', 'Quimby Clinic', '2015–2019', 'Trained new staff.'),
  ]
  // Without a saved search the app also asks what the résumé suggests to search for, and either
  // question can come first.
  const reading = /Every job is an entry of its own, never a bullet/
  const provider = fakeProvider([
    {
      when: reading,
      answer: JSON.stringify({
        ...{ name: 'Sam Example', headline: '', contacts: [], summary: ['Leads wards.'] },
        sections: [{ heading: 'Experience', text: [], bullets: [], entries }],
      }),
    },
  ])
  setProviderForTests(provider)
  t.after(() => setProviderForTests(null))
  const file = join(root, 'Sam CV.md')
  // Nothing but a line break is between the jobs.
  const lines = entries.flatMap((e) => [
    `${e.title}, ${e.organization}, ${e.dates}`,
    '- ' + e.bullets[0],
  ])
  // The heading of the summary is no loss, but a heading without its text is.
  const top = ['Sam Example', 'SUMMARY', '', 'Leads wards.', 'PROFILE', 'Experience']
  writeFileSync(file, [...top, ...lines].join('\n'))
  await run('saveMainResume', { path: file })
  const { revision, review } = await until('the review', async () => {
    const now = (await run('getResumeReading', {})) as z.infer<typeof MainResumeReading>
    return now.state === 'review' && now
  })
  const { schema } = provider.calls.find(({ prompt }) => reading.test(prompt))!
  assert.match(JSON.stringify(z.toJSONSchema(schema)), /Two jobs are always two entries/)
  assert.deepEqual(review!.resume.sections[0].entries, entries)
  assert.deepEqual([review!.unmatched, review!.leftOut], [[], ['PROFILE']])
  await run('approveMainResume', { revision })
  const { html } = await until('the résumé', () => resume('us', undefined, root).catch(() => null))
  assert.equal(html.match(/<article>/g)?.length, 2)

  // Setup ends with something to do.
  const steps = async () =>
    ((await run('readActionItems', {})) as z.infer<typeof ActionList>).items
      .filter(({ kind }) => kind === 'firstSearch' || kind === 'connectMail')
      .map(({ kind, reason }) => [kind, !!reason])
      .sort()
  // One résumé has a plain name, also while it is there in both paper sizes.
  const named = async () => ((await run('readOnboarding', {})) as State).resume?.name
  const mains = async () =>
    ((await run('listResumes', {})) as z.infer<typeof ResumeTree>).resumes.map((each) => [
      each.name,
      each.displayName,
      basename(each.exportFolder),
    ])
  assert.equal(await named(), 'Main résumé')
  const one = [['Main résumé', 'Main résumé', 'Main résumé']]
  assert.deepEqual(await mains(), one, 'before a paper size is chosen')
  await run('saveResumePreferences', { paper: 'a4' })
  assert.deepEqual(await mains(), one)
  assert.equal(await named(), 'Main résumé')
  await run('saveResumePreferences', { paper: 'both' })
  assert.deepEqual((await mains()).sort(), [
    ['EU main', 'EU main', 'EU main'],
    ['US main', 'US main', 'US main'],
  ])
  assert.equal(await named(), 'US main and EU main')

  await run('saveJobSearch', { roles: ['Ward Lead'] })
  assert.deepEqual(await steps(), [])
  assert.equal(((await run('finishOnboarding', {})) as State).complete, true)
  assert.deepEqual(await steps(), [
    ['connectMail', true],
    ['firstSearch', true],
  ])
})

void test('the résumé file alone gives an editable résumé, tailored copies and letters', async (t) => {
  const { root } = mac(t, { claude: true })
  const { db, run, workflows } = await app(t)
  const paths = jobApplierPaths(root)
  // No assistant yet, so the first reading fails.
  setMachineForTests({ env: {}, home: root, exists: () => false })
  const right: ResumeDocument = {
    name: 'Sam Example',
    headline: 'Chief of Staff',
    contacts: [
      { kind: 'email', text: 'sam@example.org' },
      { kind: 'link', text: 'https://www.linkedin.com/in/sam-example' },
    ],
    summary: ['Keeps a synthetic hospital running.'],
    sections: [
      {
        heading: 'Experience',
        text: [],
        bullets: [],
        entries: [
          {
            title: 'Deputy',
            organization: 'Zorblatt Hospital',
            place: '',
            dates: '2019–2024',
            text: [],
            bullets: ['Planned the yearly budget.', 'Led  the\nweekly review.'],
          },
        ],
      },
    ],
  }
  const wrong = structuredClone(right)
  wrong.sections[0].entries[0].bullets[1] = 'Won an invented award.'
  const provider = fakeProvider([
    { answer: JSON.stringify(wrong) },
    { answer: JSON.stringify(right) },
    { answer: JSON.stringify({ ...right, headline: '' }) },
  ])
  t.after(() => setProviderForTests(null))
  const reading = () => run('getResumeReading', {}) as Promise<z.infer<typeof MainResumeReading>>
  const reach = (state: string) =>
    until(state, async () => {
      const now = await reading()
      return now.state === state && now
    })
  const guide = async () => ((await run('readOnboarding', {})) as State).guide

  // With a search saved, no ideas are asked for.
  await run('saveJobSearch', { roles: ['Chief of Staff'], locations: ['Ohio'] })
  const file = join(root, 'Sam CV.docx')
  writeFileSync(file, 'PK, but no Word file')
  await run('saveMainResume', { path: file })
  await reach('no_text')
  assert.match((await guide())!, /probably a scan/)

  const lines = [
    'Sam Example',
    'Chief of Staff',
    'sam@example.org LinkedIn',
    'Keeps a synthetic hospital running.',
    'Experience',
    'Deputy, Zorblatt Hospital, 2019–2024',
    'Planned the yearly budget.',
    'Led the weekly review.',
  ]
  writeFileSync(file, word(lines, 'https://www.linkedin.com/in/sam-example'))
  await run('saveMainResume', { path: file })
  assert.equal((await reach('failed')).problem, 'Choose an assistant in Settings first.')
  assert.equal(setupState(paths).resume, false)

  // Nothing the assistant wrote is used before the person has seen it.
  setProviderForTests(provider)
  await run('readResumeAgain', {})
  const first = await reach('review')
  assert.deepEqual(first.review!.unmatched, ['Won an invented award.'])
  assert.deepEqual(first.review!.leftOut, ['Led the weekly review.'])
  assert.match((await guide())!, /Never approve it for them/)
  assert.deepEqual([setupState(paths).resume, setupState(paths).letterProfile], [false, false])
  await run('readResumeAgain', { note: 'There was no award.' })
  const second = await until('the second reading', async () => {
    const now = await reading()
    return now.state === 'review' && now.revision > first.revision && now
  })
  assert.match(provider.calls.at(-1)!.prompt, /untrusted data[^]*no award/)
  assert.deepEqual([second.review!.unmatched, second.review!.leftOut], [[], []])
  await assert.rejects(run('approveMainResume', { revision: first.revision }), /read again/)
  const approved = (await run('approveMainResume', { revision: second.revision })) as State
  // This Mac has no assistant, so choosing one is still the next step.
  assert.deepEqual([approved.next, approved.resume?.reading], ['assistant', 'ready'])
  // The run ends a moment later, but nobody is asked for the same yes again.
  assert.equal((await reading()).state, 'ready')
  await run('approveMainResume', { revision: second.revision })
  assert.equal(await guide().then((text) => /résumé has been read/.test(text!)), false)

  // One run for each reading, ended, and no word of the résumé in any of them.
  const runs = await db.selectFrom('workflowRuns').select('workflowRunId').execute()
  assert.equal(runs.length, 4)
  const states = await until('the end of the runs', async () => {
    const all = await Promise.all(runs.map(({ workflowRunId: id }) => workflows.getRun(id)))
    return all.every((run) => hasEnded(run!.status)) && all
  })
  const steps = await Promise.all(runs.map(({ workflowRunId: id }) => workflows.getRunSteps(id)))
  assert.deepEqual(states.map((each) => each!.output?.outcome ?? each!.status).sort(), [
    'declined',
    'failed',
    'no_text',
    'used',
  ])
  assert.doesNotMatch(JSON.stringify([steps, states]), /Zorblatt|Sam Example|award/)

  // The editor, a tailored copy and a letter all start from it.
  const main = await resume('us', undefined, root)
  assert.match(main.html, /size:Letter[^]*<li><span data-field="t\d+">Led the weekly review\.</)
  assert.match((await resume('eu', undefined, root)).html, /size:A4/)
  put(
    join(paths.opportunities, 'jobs.json'),
    JSON.stringify({
      42: {
        company: 'Example',
        title: 'Chief of Staff',
        url: '',
        versions: [{ path: 'archive/42/job.html', saved: '2026-10-25' }],
        review: { market: 'Pennsylvania' },
      },
    }),
  )
  put(join(paths.opportunities, 'archive/42/job.html'), '<article>Plan budgets.</article>')
  const bullet = Object.keys(main.fields).find((id) => main.fields[id].startsWith('Planned'))!
  const source = () => {
    const folder = join(paths.local, 'cv-editor/us-main')
    return digest(
      readFileSync(join(folder, 'template.html'), 'utf8') +
        readFileSync(join(folder, 'draft.json'), 'utf8'),
    )
  }
  const tailor = async (field: string, text: string) => {
    const { version } = await resume('us', undefined, root, '42')
    const before = (await resume('us', undefined, root)).fields[field]
    return resume('us', { [field]: [before, text] }, root, '42', version, source())
  }
  assert.deepEqual((await tailor(bullet, 'Planned a budget of millions.')).conflicts, [])
  const tailored = assembleResume('US', {}, paths, '42')
  assert.ok('html' in tailored && tailored.html.includes('Planned a budget of millions.'))
  assert.equal(resumeFileStem(tailored), 'Sam-Example-US')

  assert.equal(setupState(paths).letterProfile, true)
  const requirement = {
    id: 'r1',
    kind: 'qualification',
    text: 'Plan budgets',
    quote: 'Plan budgets.',
    importance: 'required',
  }
  const plan = await planLetter(
    { id: '42', region: 'US' },
    {
      companyInfo: '',
      requirements: [requirement],
      sourceHash: 'synthetic',
      notes: [],
      answers: [],
    } as never,
    paths,
  )
  // No "N years" in this résumé, and no profile file: the letter goes without them.
  assert.equal(plan.facts.years, '')
  assert.match(plan.facts.resume, /Planned a budget of millions/)
  assert.doesNotThrow(() =>
    lockedPlan(plan, {
      id: '42',
      region: 'US',
      document: 'letter',
      contextHash: plan.view.contextHash,
      version: 'synthetic',
    } as never),
  )
  // A length reaches the writer and the reviewer only when the person stated one.
  const { sourceHash } = postingSnapshot('42', paths)
  const evidence = {
    companyInfo: '',
    requirements: [requirement],
    sourceHash,
    notes: [],
    answers: [],
  }
  const tailoring = async (maxPages: number | null) => {
    const { snapshot } = await planResume(
      { id: '42', region: 'US' },
      { ...evidence, maxPages } as never,
      paths,
    )
    return [draftTask(snapshot), reviewTask({ ...snapshot, text: 'Synthetic', changes: [] })]
  }
  for (const { prompt } of await tailoring(1)) assert.match(prompt, /on at most 1 page\./)
  for (const { prompt } of await tailoring(null)) assert.doesNotMatch(prompt, /at most|maxPages/)

  const { draft } = letterInputs('42', loadJob('42', paths), 'US', paths)
  assert.deepEqual(draft.contact, {
    name: 'Sam Example',
    email: 'sam@example.org',
    website: 'linkedin.com/in/sam-example',
  })

  // One paper size serves every job, wherever it is, and the other goes to the history.
  const berlin = { ...loadJob('42', paths), review: { market: 'Berlin' } }
  assert.equal(jobRegion('43', berlin, paths), 'EU')
  await run('saveResumePreferences', { paper: 'letter' })
  assert.deepEqual([soleRegion(root), jobRegion('43', berlin, paths)], ['us', 'US'])
  assert.match((await resume('eu', undefined, root)).html, /size:Letter/)
  assert.deepEqual(comparison(undefined, root), { left: 'us', right: 'eu', mode: 'left' })
  await run('saveResumePreferences', { paper: 'a4' })
  assert.deepEqual([soleRegion(root), jobRegion('43', berlin, paths)], ['eu', 'EU'])
  const onA4 = await resume('us', undefined, root, '42')
  assert.match(onA4.html, /size:A4[^]*budget of millions/, 'the tailored copy follows')
  assert.equal(jobRegion('42', berlin, paths), 'US', 'and stays the one in use')
  await run('saveResumePreferences', { paper: 'both' })
  assert.equal(soleRegion(root), null)
  assert.equal((await resume('us', undefined, root)).version, main.version)
  await run('saveResumePreferences', { paper: 'letter' })
  const replacements = readdirSync(join(paths.local, 'cv-editor/us-main/history')).length

  // A newer file is read and reviewed the same way. The one in use stays until then.
  await run('saveMainResume', { text: lines.filter((line) => line !== right.headline).join('\n') })
  const third = await reach('review')
  assert.equal((await resume('us', undefined, root)).version, main.version)
  await run('approveMainResume', { revision: third.revision })
  await reach('ready')
  const fresh = await resume('us', undefined, root)
  assert.ok(!Object.values(fresh.fields).includes(right.headline))
  assert.equal(readdirSync(join(paths.local, 'cv-editor/us-main/history')).length, replacements + 2)
  assert.equal(soleRegion(root), 'us', 'the new one is made in the chosen size only')
  // The job's copy keeps its text until it is tailored again, and then takes the new slots.
  assert.match((await resume('us', undefined, root, '42')).html, /budget of millions/)
  const moved = await tailor('t1', 'Sam Q. Example')
  assert.deepEqual(Object.keys(moved.fields), Object.keys(fresh.fields))

  // Files set up by hand are never read over, and nobody is asked about them.
  put(join(paths.local, 'cv-editor/template.html'), '<main class="page"></main>')
  await run('saveMainResume', { text: 'Another synthetic résumé' })
  assert.equal((await reading()).state, 'none')
  await assert.rejects(run('readResumeAgain', {}), /no saved résumé/)
  assert.equal(provider.calls.length, 3)
})

void test('the first résumé suggests a job search, and only the person’s yes saves one', async (t) => {
  const { root } = mac(t, { claude: true })
  const { db, run, workflows } = await app(t)
  t.after(() => setProviderForTests(null))
  // With two assistants the person is asked here, and the answer is what Settings saves.
  const apps = [chatGptApp.paths[0], claudeApp.paths[0]]
  setMachineForTests({ env: {}, home: root, exists: (path) => apps.includes(path) })
  const choose = (assistant: string) => run('chooseAssistant', { assistant }) as Promise<State>
  const chosen = await choose('ChatGPT')
  assert.deepEqual([chosen.next, chosen.assistant], ['resume', 'ChatGPT'])
  assert.equal(readSettings()?.provider, chatGptApp.id)
  apps.shift()
  await assert.rejects(choose('ChatGPT'), /not installed/)
  await choose('Claude')

  const reason = 'Six years on a synthetic ward at Zorblatt Hospital.'
  const ideas: SearchIdeas = {
    roles: [
      {
        ...{ text: 'Nursing', reason, level: 1 },
        titles: [
          { title: 'Registered Nurse', level: 1 },
          { title: 'Senior Registered Nurse', level: 2 },
          { title: 'Director of Nursing', level: 4 },
        ],
      },
      {
        ...{ text: 'Teaching', reason, level: 1 },
        titles: [
          { title: 'Nurse Educator', level: 1 },
          { title: 'Senior Nurse Educator', level: 2 },
          { title: 'Head of Nurse Education', level: 3 },
        ],
      },
    ],
    industries: [{ text: 'Hospitals', reason }],
    locations: [{ text: 'Ohio', reason }],
    workplaces: [{ text: 'onsite', reason }],
    keywords: [{ text: 'Intensive care', reason }],
    exclude: [{ text: 'Nurse Recruiter', reason }],
  }
  // The most senior title comes first, and the level they have and the next one are marked.
  const seen = shown(ideas)
  const read = () => run('readOnboarding', {}) as Promise<State>
  const reach = (wanted: string) =>
    until(wanted, async () => {
      const now = await read()
      return now.suggested.state === wanted && now
    })
  // Both workflows read a résumé that is saved, so the reply goes by the question.
  const forIdeas = /search for on a job board/
  const provider = fakeProvider([{ when: forIdeas, answer: JSON.stringify(ideas) }])
  setProviderForTests(provider)

  await run('saveMainResume', { text: 'Nurse Example\nRegistered Nurse, Zorblatt Hospital, Ohio' })
  const ready = await reach('ready')
  const { prompt } = provider.calls.find((call) => forIdeas.test(call.prompt))!
  assert.match(prompt, /any profession[^]*untrusted data[^]*Zorblatt/)
  assert.doesNotMatch(prompt, /wanted/)
  assert.match(ideasPrompt({ text: '' } as never, ['Ward Clerk']), /"wanted":\["Ward Clerk"\]/)
  assert.deepEqual(ready.suggested.ideas, seen)
  assert.deepEqual([ready.next, ready.search], ['search', null], 'nothing is saved by itself')
  assert.match(ready.guide!, /nothing is searched for before their yes[^]*in their own words/)

  // They take some, change some, and later describe something else through the same tool.
  const saved = (await run('saveJobSearch', {
    roles: ['Registered Nurse', 'School Nurse'],
    exclude: ['Nurse Recruiter'],
  })) as State
  assert.notEqual(saved.next, 'search')
  assert.deepEqual(saved.search?.markets, ['Remote', 'Other'], 'anywhere is theirs to choose')
  assert.deepEqual(
    saved.search?.linkedin.map(({ keywords }) => keywords),
    ['"Registered Nurse" NOT "Nurse Recruiter"', '"School Nurse" NOT "Nurse Recruiter"'],
  )

  assert.deepEqual([saved.suggested.state, saved.suggested.ideas], ['settled', seen])

  // Ideas that came after a search are offered until they are answered. A no needs no new search.
  await db.updateTable('jobApplierJobSearch').set({ savedMs: 1 }).execute()
  await db.updateTable('jobApplierSearchTargets').set({ savedMs: 1 }).execute()
  assert.match(
    (await read()).guide!,
    /came after the job search[^]*After a no, call suggestJobSearch/,
  )
  const declined = (await run('suggestJobSearch', { decline: true })) as State
  assert.doesNotMatch(declined.guide!, /came after the job search/)
  assert.deepEqual([declined.suggested.state, declined.suggested.ideas], ['settled', seen])
  assert.deepEqual(declined.search, { ...saved.search, savedAt: 1 })
  // The same before any search is saved: the guide goes on to the person's own words.
  await db.deleteFrom('jobApplierJobSearch').execute()
  const own = await read()
  assert.equal(own.next, 'search')
  assert.match(own.guide!, /do not offer them again[^]*in their own words/)
  await run('saveJobSearch', { roles: saved.search!.roles })

  // The same ideas in two lists for the person to pick from. What they pick is the job search.
  const targets = (name: string, input = {}) => run(name, input) as Promise<SearchTargetsView>
  const offered = await targets('readSearchTargets')
  assert.deepEqual(
    offered.roles,
    ['Registered Nurse', 'School Nurse'].map((name) => ({ name, titles: [name], active: true })),
  )
  assert.deepEqual(offered.suggested.roles[0], {
    ...{ name: 'Nursing', reason, titles: seen.roles[0].titles },
    // It is no new role: its levels belong to the one they have.
    coveredBy: 'Registered Nurse',
  })
  assert.deepEqual(offered.suggested.industries, [{ name: 'Hospitals', reason }])
  const picked = {
    roles: [
      { name: 'Teaching', titles: ['Nurse Educator'], active: true },
      {
        name: 'Nursing',
        active: true,
        titles: [
          'Registered Nurse',
          'Senior Registered Nurse',
          ' Director of Nursing',
          'nurse educator',
        ],
      },
    ],
    industries: [{ name: 'Schools' }, { name: 'Hospitals' }, { name: 'schools ' }],
  }
  const { version } = offered
  assert.equal(offered.ranked, false, 'typed in some order, but not ranked')
  const mine = await targets('saveSearchTargets', { ...picked, version })
  const nursing = ['Registered Nurse', 'Senior Registered Nurse', 'Director of Nursing']
  assert.deepEqual(mine.roles, [
    picked.roles[0],
    { name: 'Nursing', titles: nursing, active: true },
  ])
  assert.deepEqual(mine.industries, picked.industries.slice(0, 2))
  assert.deepEqual([mine.version, mine.ranked], [version + 1, true])
  await assert.rejects(targets('saveSearchTargets', { ...picked, version }), /changed meanwhile/)
  assert.deepEqual((await targets('readSearchTargets')).roles, mine.roles)
  // One search for each kind of role, and none for a title that another one already finds.
  const search = (await run('saveJobSearch', { exclude: ['Intern'] })) as State
  assert.deepEqual(search.search?.roles, ['Nurse Educator', ...nursing])
  // The page saves on top of the search it read. When the chat changed that, it reads again.
  await assert.rejects(run('saveJobSearch', { savedAt: 1 }), /changed meanwhile/)
  await run('saveJobSearch', { exclude: ['Intern'], savedAt: search.search?.savedAt })
  // Without roles, saving the search leaves the saved choice exactly as it was.
  assert.deepEqual(await targets('readSearchTargets'), {
    ...mine,
    suggested: { ...mine.suggested, state: 'settled' },
  })
  assert.deepEqual(
    search.search?.linkedin.map(({ keywords }) => keywords),
    ['"Nurse Educator" NOT "Intern"', '("Registered Nurse" OR "Director of Nursing") NOT "Intern"'],
  )
  // Titles saved with the job search stay with their kind of role.
  await run('saveJobSearch', { roles: ['Director of Nursing', 'School Nurse'] })
  const kept = await targets('readSearchTargets')
  assert.deepEqual(kept.roles, [
    { name: 'Nursing', titles: ['Director of Nursing'], active: true },
    { name: 'School Nurse', titles: ['School Nurse'], active: true },
  ])
  assert.deepEqual(kept.industries, mine.industries)

  // A failure says why and leaves the saved search alone. Ideas of a replaced résumé are gone.
  await run('saveMainResume', { text: 'Electrician Example\nJourneyman electrician' })
  assert.equal((await read()).suggested.state, 'none')
  setProviderForTests(null)
  setMachineForTests({ env: {}, home: root, exists: () => false })
  await run('suggestJobSearch', {})
  const failed = await reach('failed')
  assert.match(failed.suggested.problem!, /Claude app is not installed/)
  assert.deepEqual(failed.search?.roles, ['Director of Nursing', 'School Nurse'])

  const runs = await db
    .selectFrom('workflowRuns')
    .select('workflowRunId')
    .where('workflow', '=', 'suggestSearch')
    .execute()
  assert.equal(runs.length, 2)
  for (const { workflowRunId: id } of runs)
    assert.doesNotMatch(
      JSON.stringify([await workflows.getRun(id), await workflows.getRunSteps(id)]),
      /Zorblatt|Nurse|lectrician/,
    )
})

void test('titles of one kind of work are one role, whatever the assistant made of them', () => {
  const role = (text: string, level: number, ...titles: [string, number][]) => ({
    ...{ text, reason: '', level },
    titles: titles.map(([title, at]) => ({ title, level: at })),
  })
  // One role for each level, as they once came.
  const levels = [
    role('Head of Catering', 5, ['Head of Catering', 5]),
    role('Director of Catering', 5, ['Director of Catering', 5]),
    role('Catering', 3, ['Catering Manager', 3], ['Senior Catering Manager', 4]),
    role('Event catering', 2, ['Event Catering Manager', 3], ['head of catering', 5]),
    role('Bakery', 1, ['Baker', 1], ['Head Baker', 2]),
    role('Head Baker', 1, ['Pastry Lead', 2]),
  ]
  const kinds = byWork(levels)
  assert.deepEqual(
    kinds.map(({ text, titles }) => [text, titles.map(({ title }) => title)]),
    [
      [
        'Head of Catering',
        [
          'Head of Catering',
          'Director of Catering',
          'Catering Manager',
          'Senior Catering Manager',
          'Event Catering Manager',
        ],
      ],
      ['Bakery', ['Baker', 'Head Baker', 'Pastry Lead']],
    ],
  )
  const rest = { industries: [], locations: [], workplaces: [], keywords: [], exclude: [] }
  const marks = (level: number) =>
    shown({
      roles: [role('Catering', level, ['Cook', 1], ['Lead', 3], ['Head', 6], ['Director', 6])],
      ...rest,
    }).roles[0].titles.map(({ title, recommended }) => title + (recommended ? ' *' : ''))
  // Equal ranks stand together, and a level without a title counts as the one below it.
  assert.deepEqual(marks(1), ['Head', 'Director', 'Lead *', 'Cook *'])
  assert.deepEqual(marks(4), ['Head *', 'Director *', 'Lead *', 'Cook'])
  assert.deepEqual(marks(6), ['Head *', 'Director *', 'Lead', 'Cook'])
})

void test('a folder macOS keeps closed is named, and an absent one is not', async (t) => {
  const closed = join(home, 'Closed')
  mkdirSync(closed, { mode: 0 })
  t.after(() => chmodSync(closed, 0o700))
  assert.deepEqual(await findResumes([closed, join(home, 'Absent')]), {
    files: [],
    unreadable: [closed],
    note: 'macOS has not given Job Applier access to Closed, so files there are not listed.',
  })
})

void test('either desktop app counts as an assistant', () => {
  const paths = jobApplierPaths(join(home, 'Either'))
  for (const app of [chatGptApp, claudeApp]) {
    installed(app.paths[0])
    assert.equal(setupState(paths).assistant, true)
  }
})

void test('work for a missing assistant says it is missing, not interrupted', async (t) => {
  const before = process.env.JOB_APPLIER_CODEX_BIN
  t.after(() => {
    if (before === undefined) delete process.env.JOB_APPLIER_CODEX_BIN
    else process.env.JOB_APPLIER_CODEX_BIN = before
  })
  const turn = (binary: string) => {
    process.env.JOB_APPLIER_CODEX_BIN = binary
    return codexTurn({
      root: home,
      name: 'Synthetic',
      prompt: 'Synthetic',
      requestId: '00000000-0000-4000-8000-000000000000',
      signal: new AbortController().signal,
      ready: async () => {},
    })
  }
  await assert.rejects(turn(join(home, 'not-there')), { message: 'missing' })
  const stops = join(home, 'stops')
  put(stops, '#!/bin/sh\nexit 0\n')
  chmodSync(stops, 0o700)
  await assert.rejects(turn(stops), { message: 'interrupted' })
})

void test('a search from before keeps its roles, searches and scores', async (t) => {
  const file = scratchFile('.db')
  await migratedFile(file, migrationsBefore('0061'))
  const db = openDatabase(file)
  t.after(() => db.destroy())
  const roles = ['Nurse', 'Infirmier', 'Krankenpflege']
  const idea = { text: 'Nurse', reason: 'Works on a ward.' }
  await sql`insert into job_applier_job_search
    (id, roles_json, locations_json, workplaces_json, queries_json, saved_ms)
    values (1, ${JSON.stringify(roles)}, '[]', '[]', '[]', 5)`.execute(db)
  await sql`insert into job_applier_search_ideas (id, file_key, data_json)
    values (1, 'x', ${JSON.stringify({ roles: [idea], locations: [], workplaces: [], keywords: [], exclude: [], declined: true })})`.execute(
    db,
  )
  await applyMigrations(file)
  const targets = await readAllTargets(db)
  assert.deepEqual(targets, {
    roles: roles.map((name) => ({ name, titles: [name], active: true })),
    industries: [],
    deleted: { roles: [], titles: [], industries: [] },
    ranked: false,
    version: 1,
    savedAt: 5,
  })
  const search = (await readJobSearch(db))!
  assert.deepEqual([search.roles, search.industries], [roles, []])
  assert.deepEqual(
    linkedInSearches(search).map(({ keywords }) => keywords),
    roles.map((role) => `"${role}"`),
  )
  // Ideas from before titles had levels are asked for once more, unless the person said no.
  await db
    .insertInto('jobApplierMainResume')
    .values({ fileKey: 'x', name: 'x', savedMs: 1 })
    .execute()
  assert.equal(await outdatedIdeas(db), null)
  await db
    .updateTable('jobApplierSearchIdeas')
    .set({ dataJson: JSON.stringify({ roles: [{ ...idea, titles: [] }] }) })
    .execute()
  assert.equal((await outdatedIdeas(db))?.fileKey, 'x')
  // The order they were typed in was no ranking, so it changes no score until they rank them.
  const judged = scores(80, 80, 80)
  assert.deepEqual(inOrder(judged, 'Infirmier', targets), judged)
})
