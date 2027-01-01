// The search for jobs, in the real app with a stand-in browser that shows invented LinkedIn pages.
import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { test, type TestContext } from 'node:test'
import type { JobSearchRun } from '../../src/job-search/job-search-run.schemas.js'
import {
  cardOf,
  isClear,
  listingOf,
  placeAmong,
  placeReason,
  titleReason,
} from '../../src/job-search/listing-text.js'
import {
  closedFor,
  confirmGone,
  dueListings,
  elsewhere,
  insteadOf,
  verdictOf,
} from '../../src/job-search/listing-check.js'
import { JobState } from '../../src/job-applier/tracker.schemas.js'
import { archiveTrackerJobs } from '../../src/job-applier/tracker.js'
import { companyIdFor } from '../../src/job-applier/companies.js'
import { applicationFolder, writeJson } from '../../src/job-applier/storage.js'
import { addApplication } from '../lib/fixtures/areas/applications.js'
import { linkedInSearches } from '../../src/job-applier/job-search.js'
import { receiveIntake } from '../../src/job-applier/scout.js'
import { setProviderForTests } from '../../src/providers/registry.js'
import { storedTask } from '../../src/providers/stored-task.js'
import { taskQueue } from '../../src/providers/task-queue.js'
import {
  closedForm,
  deadPages,
  found,
  laterPage,
  linkedInPages,
  postingOf,
  searchPlaces,
} from '../lib/fixtures/areas/job-search.js'
import { localApp, until } from '../lib/fixtures/local-app.js'
import { standInChrome, type StandInPage } from '../lib/fixtures/stand-in-chrome.js'

const { berlin, amsterdam, unclear } = searchPlaces

async function app(t: TestContext, places: string[], more: Record<string, StandInPage> = {}) {
  const host = await localApp(t, {
    assistant: 'process.exit(0)',
    env: { JOB_APPLIER_BROWSER_BIN: standInChrome(linkedInPages(more)) },
  })
  await host.start()
  const { backgroundBrowser } = host.services()
  await backgroundBrowser.choose('background')
  t.after(() => backgroundBrowser.stop())
  await host.post('/onboarding/search/save', {
    roles: ['Head of Product'],
    locations: places,
    workplaces: ['hybrid', 'remote'],
    exclude: ['Intern'],
  })
  const read = async () => (await host.post('/search/run/read', {})).run as JobSearchRun
  return {
    ...host,
    read,
    begin: (body = {}) => host.post('/search/run/start', body),
    async ended() {
      // Asks for the state alone: reading the whole search at every look would slow it down.
      const runs = host.db.selectFrom('workflowRuns').select('workflowRunId')
      const open = runs.where('status', 'in', ['running', 'suspended'])
      await until('the end of the search', async () => !(await open.execute()).length)
      const run = await read()
      assert.notEqual(run.state, 'running')
      return run
    },
    tracked: async () =>
      (await host.db.selectFrom('jobApplierJobs').select('jobId').orderBy('jobId').execute()).map(
        ({ jobId }) => Number(jobId),
      ),
    news: () =>
      host.db.selectFrom('jobApplierEvents').selectAll().where('kind', '=', 'searchForJobs'),
  }
}
const ids = (run: JobSearchRun) =>
  run.places.map(({ added }) => added.map(({ jobId }) => Number(jobId)))

void test('new jobs of each place are added once, and an unclear place waits for the person', async (t) => {
  const host = await app(t, [berlin, unclear, amsterdam])
  const { started, run: first } = await host.begin()
  assert.equal(started, true)
  // A second start gives the search that runs.
  const again = await host.begin({ places: [berlin] })
  assert.deepEqual([again.started, again.run.runId], [false, first.runId])
  const run = await host.ended()
  // The app starts its browser with exactly these. With --use-mock-keychain, which the test on a
  // real browser adds, it could not read the sign-in that is saved in its folder.
  const folder = join(host.root, 'local/browser')
  assert.deepEqual(JSON.parse(readFileSync(join(folder, 'arguments.json'), 'utf8')), [
    '--user-data-dir=' + folder,
    '--remote-debugging-pipe',
    '--no-first-run',
    '--no-default-browser-check',
    '--no-startup-window',
    '--disable-renderer-backgrounding',
  ])
  assert.deepEqual(ids(run), [[found.first.id, found.second.id], [], [found.dutch.id]])
  assert.deepEqual(
    run.places.map(({ state, name }) => [state, name]),
    [
      ['done', 'Berlin, Berlin, Germany'],
      ['needs_person', null],
      ['done', 'Amsterdam, North Holland, Netherlands'],
    ],
  )
  assert.match(run.places[1].problem!, /Springfield, Illinois.*Springfield, Missouri/)
  assert.deepEqual([run.state, run.stop, run.added], ['needs_person', null, 3])
  assert.deepEqual(
    run.places[0].skipped.map(({ company, reason }) => `${company}: ${reason}`),
    [
      'Marrowby Tools: The title fits none of the roles.',
      'Quillfen: The title is one to leave out.',
      'Oakmere: It is in United States, not near Berlin, Berlin, Germany.',
      'Tarnside: On-site is not a workplace you want.',
    ],
  )
  const expected = [found.first.id, found.second.id, found.dutch.id]
  assert.deepEqual(await host.tracked(), expected)
  const [event, ...more] = await host.news().execute()
  assert.equal(more.length, 0)
  assert.match(
    event.summary,
    /\(Berlin, Berlin, Germany: 2; Amsterdam, North Holland, Netherlands: 1\)/,
  )
  const { items } = await host.post('/editor/actions', {})
  const item = items.find(({ kind }: { kind: string }) => kind === 'jobSearch')
  assert.match(item.reason, /Springfield/)
  // LinkedIn's number is part of the saved searches from now on.
  const { search } = await host.post('/onboarding/read', {})
  assert.match(search.linkedin[0].url, /geoId=101$/)

  // A job that the person archived is not found again.
  const { jobs } = await host.post('/editor/tracker', {})
  const job = jobs.find(({ id }: { id: string }) => Number(id) === found.first.id)
  const archive = { jobs: [{ jobId: job.id, version: job.version }], reason: 'unavailable' }
  assert.deepEqual(await host.post('/editor/tracker/archive', archive), { changed: 1 })
  await host.begin({ places: [berlin] })
  const second = await host.ended()
  assert.notEqual(second.runId, run.runId)
  assert.deepEqual([second.state, second.added, second.places[0].alreadyTracked], ['done', 0, 2])
  assert.deepEqual(await host.tracked(), expected)
})

void test('a swapped place saves nothing, and the next gets its number from the places searched before', async (t) => {
  // The address keeps the number of the place before. The box then lists the new one.
  const name = 'Amsterdam, North Holland, Netherlands'
  const list = { name, role: 'link', under: 'Recent', href: '/jobs/search/?geoId=102' }
  const pages: Record<string, StandInPage> = linkedInPages()
  const typed = `/jobs/search/?typed=${encodeURIComponent(unclear)}`
  const host = await app(t, [berlin, amsterdam, unclear], {
    '/jobs/search/?geoId=101': pages['/jobs/search/?geoId=102'],
    '/jobs/search/?chosen=102&geoId=102': { controls: [] },
    '/jobs/search/?box=1': { controls: [...pages['/jobs/search/?box=1'].controls!, list] },
    // Nothing appears after the other place is typed, and the result says so.
    [typed]: { controls: pages[typed].controls!.slice(0, 2) },
  })
  await host.begin()
  const run = await host.ended()
  assert.deepEqual([run.places[1].name, ids(run)], [name, [[], [found.dutch.id], []]])
  assert.equal(run.places[0].state, 'failed')
  assert.match(run.places[0].problem!, /showed Amsterdam instead of Berlin/)
  assert.match(run.places[2].problem!, /listed no place after “Springfield, United States” was/)
})

void test('a sign-in page hands the rest of the search to the person’s browser, told once', async (t) => {
  const host = await app(t, [berlin, amsterdam], {
    [`/jobs/view/${found.second.id}/`]: { otherwise: '/login' },
  })
  const { second, dutch } = found
  const link = (prompt: string) => /\/scout\/intake\/([\w-]{32})/.exec(prompt)![1]
  const queue = taskQueue(host.db)
  const asked: string[] = []
  setProviderForTests({
    id: 'stand-in',
    ...storedTask(queue, 'stand-in', {} as never),
    status: () => Promise.reject(new Error('Not asked')),
    async start(request) {
      const { prompt, browser, taskId, runId, deadlineMs, capability: kind } = request
      asked.push(browser!.use)
      const data = JSON.parse(prompt.split('Data: ').at(-1)!)
      let answer: object
      if (data.intake) {
        const { url, title, company } = data
        const listing = Object.values(found).find(({ id }) => url.includes(id))!
        const workplace = (listing.workplace ?? 'onsite').toLowerCase()
        answer = { saved: true, place: listing.full, workplace }
        const body = `${company} looks for a ${title}. `.repeat(12)
        const header = `${company}\n${title}\nSomewhere`
        const html = `<p>${body}</p>`
        await receiveIntake(link(prompt), [{ url, title, header, html, body }])
      } else if (data.place)
        answer = { places: [{ name: 'Amsterdam, North Holland, Netherlands', geoId: '102' }] }
      else {
        const { title, company, place } = dutch
        const job = { title, company, place, workplace: 'hybrid', jobId: String(dutch.id) }
        const other = { ...job, title: 'Product Specialist', jobId: '9000000099' }
        answer = { place: 'Amsterdam', jobs: [other, job] }
      }
      const task = { taskId, runId, deadlineMs, kind, browser, provider: 'stand-in' }
      await queue.store(task, Date.now(), { answer: JSON.stringify(answer) })
    },
  })
  t.after(() => setProviderForTests(null))
  await host.begin()
  const run = await host.ended()
  assert.deepEqual([run.state, run.stop], ['done', null])
  assert.deepEqual(ids(run), [[found.first.id, second.id], [dutch.id]])
  // Three listings, a place and its results. One listing says only on its page that it is on-site.
  assert.deepEqual(asked, Array(5).fill('person'))
  assert.match(JSON.stringify(run.places[0].skipped), /Tarnside.*On-site/)
  assert.deepEqual(await host.tracked(), [found.first.id, second.id, dutch.id])
  const news = host.db.selectFrom('jobApplierEvents').selectAll()
  assert.equal((await news.where('kind', '=', 'browserFallback').execute()).length, 1)
})

void test('a search that cannot save its first job stops, and does not blame LinkedIn', async (t) => {
  const host = await app(t, [berlin, amsterdam])
  mkdirSync(host.paths.opportunities, { recursive: true })
  writeFileSync(join(host.paths.opportunities, 'jobs.json'), 'no catalogue')
  await host.begin()
  const run = await host.ended()
  assert.deepEqual([run.state, run.stop, run.added], ['failed', null, 0])
  assert.match(run.summary, /found “Head of Product” at Marrowby Tools but could not save it/)
  assert.doesNotMatch(run.summary, /pages could not be read/)
  assert.deepEqual(
    run.places.map(({ state }) => state),
    ['failed', 'waiting'],
  )
  const steps = await host.services().workflowRunService!.getRunSteps(run.runId)
  assert.equal(steps.filter(({ rpcName }) => rpcName === 'openSearchedJob').length, 1)
  assert.equal((await host.news().execute()).length, 1)
})

void test('a search goes on after a crash, and after it was cut off for good', async (t) => {
  const host = await app(t, [berlin, amsterdam])
  // It dies once the first job is saved, before Pikku knows it.
  const died = host.dieAt('saveSearchedJob', 'after')
  const { run: first } = await host.begin()
  await died
  await host.lapse()
  // The run used up its attempts, as after several crashes.
  await host.db
    .updateTable('workflowRuns')
    .set({ status: 'failed' })
    .where('workflowRunId', '=', first.runId)
    .execute()
  await host.start()
  await host.launched()
  const run = await host.ended()
  assert.notEqual(run.runId, first.runId)
  assert.equal(run.state, 'done')
  assert.deepEqual(await host.tracked(), [found.first.id, found.second.id, found.dutch.id])
  assert.equal((await host.news().execute()).length, 1)
  // Nothing is left to go on with.
  await host.schedule('recoverJobSearch')
  assert.equal((await host.read()).runId, run.runId)
})

/** Jobs found some days ago, and what their pages say now. */
const later = {
  starred: { page: 'closed', days: 15, state: { status: 'New', selected: true } },
  untouched: { page: 'broken', days: 30, state: { status: 'New' } },
  open: { page: 'open', days: 28, state: { status: 'New' } },
  /** LinkedIn still shows it, and the employer's own page says it is closed. */
  shut: { page: 'shut', days: 27, state: { status: 'New' } },
  moved: { page: 'moved', days: 26, state: { status: 'New' } },
  young: { page: 'closed', days: 20, state: { status: 'New' } },
  applied: { page: 'closed', days: 40, state: { status: 'Applied', applied: '2026-01-06' } },
  archived: { page: 'closed', days: 40, state: { status: 'New', hiddenFromTracker: true } },
} as const
type Later = keyof typeof later
const laterJob = (name: Later) => {
  const id = String(9000000101 + Object.keys(later).indexOf(name))
  return { jobId: id, title: `Head of ${name}`, company: 'Marrowby Tools', full: 'Berlin' }
}

/** The employer gave it another title since it was saved, so only its text tells. */
const reworded = { ...laterJob('open'), title: 'Product lead' }
const laterPages = {
  open: laterPage(reworded, 'open', postingOf(laterJob('open'))),
  broken: deadPages.broken,
  shut: laterPage(laterJob('shut'), 'open'),
  moved: { otherwise: '/feed/' },
}

const dayOf = (ago: number) => new Date(Date.now() - ago * 86_400_000).toISOString().slice(0, 10)
const names = Object.keys(later) as Later[]
/** The app with these jobs in its list, signed in to LinkedIn or not. */
async function appWithOld(t: TestContext, more: Record<string, StandInPage> = {}) {
  const host = await app(t, [berlin], {
    ...Object.fromEntries(
      names.map((name) => [
        `/jobs/view/${laterJob(name).jobId}/`,
        later[name].page === 'closed'
          ? laterPage(laterJob(name), 'closed')
          : laterPages[later[name].page],
      ]),
    ),
    '/feed/': deadPages.feed,
    '/marrowby/9/apply': { otherwise: '/marrowby/9' },
    '/marrowby/9': closedForm('Head of shut'),
    '/marrowby/8/apply': { otherwise: '/login' },
    ...more,
  })
  const { db } = host
  const company = { companyId: companyIdFor('Marrowby Tools'), name: 'Marrowby Tools' }
  await db.insertInto('jobApplierCompanies').values(company).execute()
  for (const name of names) {
    const { jobId, title } = laterJob(name)
    const entered = dayOf(later[name].days)
    await db
      .insertInto('jobApplierJobs')
      .values({
        ...{ jobId, title, companyId: company.companyId, source: 'LinkedIn', location: 'Berlin' },
        listingUrl: `https://www.linkedin.com/jobs/view/${jobId}/`,
        detailsJson: JSON.stringify({ entered }),
      })
      .execute()
    await addApplication(db, jobId, later[name].state)
  }
  // One leads on to a page that says it is closed. The other asks for a sign-in, which proves nothing.
  const addresses = { shut: '/marrowby/9/apply', open: '/marrowby/8/apply', young: '/marrowby/7' }
  for (const [name, path] of Object.entries(addresses)) {
    const folder = applicationFolder(laterJob(name as Later).jobId, host.paths)
    writeJson(join(folder, 'target.json'), { application: `https://careers.example${path}` })
  }
  const saved = laterJob('open')
  const path = `archive/${saved.jobId}/0001-synthetic.html`
  const file = join(host.paths.opportunities, path)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, `<article><p>${postingOf(saved)}</p></article>`)
  writeJson(join(host.paths.opportunities, 'jobs.json'), {
    [saved.jobId]: {
      ...{ title: saved.title, company: saved.company, location: saved.full, url: '' },
      first: dayOf(later.open.days),
      versions: [{ path, saved: dayOf(later.open.days) }],
    },
  })
  const runs = () =>
    db
      .selectFrom('workflowRuns')
      .select(['status', 'output'])
      .where('workflow', '=', 'checkListings')
      .execute()
  return {
    ...host,
    signIn: () =>
      db.updateTable('jobApplierBackgroundBrowser').set({ linkedin: 'signed_in' }).execute(),
    runs,
    checked: () =>
      until('the end of the checks', async () => (await runs())[0]?.status === 'completed'),
  }
}

void test('old postings are looked at once a day, and a closed one leaves the list', async (t) => {
  const host = await appWithOld(t)
  const { db, runs } = host
  const checks = async () =>
    Object.fromEntries(
      (await db.selectFrom('jobApplierListingChecks').selectAll().execute()).map((row) => [
        names.find((name) => laterJob(name).jobId === row.jobId),
        row.result,
      ]),
    )
  const state = async (name: Later) => {
    const { jobId } = laterJob(name)
    const rows = db.selectFrom('jobApplierApplications').select(['version', 'dataJson'])
    const { version, dataJson } = await rows.where('jobId', '=', jobId).executeTakeFirstOrThrow()
    return { jobId, version, ...JobState.parse(JSON.parse(dataJson)) }
  }
  // Signed out, it starts nothing, so the day's one run is not lost.
  await host.schedule('checkListingsToday')
  assert.deepEqual(await runs(), [])
  await host.signIn()
  // It dies once the first posting is saved, before Pikku knows it.
  const died = host.dieAt('checkListing', 'after')
  await host.schedule('checkListingsToday')
  await died
  await host.lapse()
  await host.start()
  await host.checked()
  assert.deepEqual(await checks(), {
    ...{ starred: 'closed', untouched: 'gone', open: 'open', shut: 'closed', moved: 'gone' },
  })
  // Only those nobody acted on are archived, and they teach nothing. Another posting proved the
  // first to be gone. After the last one came a second look and LinkedIn's own jobs page.
  const gone = await state('untouched')
  assert.deepEqual([gone.archived?.reason, gone.archived?.by], ['unavailable', 'app'])
  const news = db.selectFrom('jobApplierEvents').select(['jobId', 'kind', 'summary'])
  const lines = await news.orderBy('jobId').execute()
  assert.deepEqual(
    lines.map((line) => [line.jobId, line.kind]),
    ['untouched', 'shut', 'moved'].map((name) => [laterJob(name as Later).jobId, 'checkListings']),
  )
  assert.match(
    lines[0].summary,
    /untouched at Marrowby Tools\. In place of the posting there was “Something went wrong”/,
  )
  assert.match(
    lines[1].summary,
    /Its application page says “This opportunity is closed and is no longer accepting applications\.”/,
  )
  assert.match(lines[2].summary, /there was “Feed \| LinkedIn”/)
  const kept = await state('starred')
  assert.deepEqual([kept.hiddenFromTracker, kept.version], [undefined, 1])
  assert.deepEqual(await db.selectFrom('jobApplierJobChoices').selectAll().execute(), [])
  const { browserRun } = await db
    .selectFrom('jobApplierOutreachState')
    .select('browserRun')
    .executeTakeFirstOrThrow()
  assert.equal(browserRun, null)
  await host.schedule('checkListingsToday')
  assert.equal((await runs()).length, 1)
  // A job the person takes back is theirs, and is looked at anew.
  const { jobId, version } = gone
  await archiveTrackerJobs(db, { jobs: [{ jobId, version }], reason: null })
  assert.equal((await checks()).untouched, undefined)
  const tomorrow = Date.now() + 86_400_000
  assert.deepEqual(
    (await dueListings(db, tomorrow)).map((id) => names.find((n) => laterJob(n).jobId === id)),
    ['untouched', 'young'],
  )
  // Before a document is written, a young one is looked at too, once. Without an address it is not.
  const before = (name: Later) =>
    host.rpc().invoke('checkBeforeWork', { jobId: laterJob(name).jobId })
  assert.deepEqual(await before('untouched'), { started: false })
  assert.deepEqual(await before('open'), { started: false })
  assert.deepEqual(await before('young'), { started: true })
  await until('the check', async () => (await checks()).young === 'closed')
  assert.deepEqual(await before('young'), { started: false })
})

void test('nothing is gone while LinkedIn itself does not work', async (t) => {
  const dead = Object.values({ ...deadPages, feed: { otherwise: '/feed/' } })
  const views = names.map((name, i) => [
    `/jobs/view/${laterJob(name).jobId}/`,
    dead[i % dead.length],
  ])
  const host = await appWithOld(t, {
    ...Object.fromEntries(views),
    '/jobs/search/': deadPages.broken,
  })
  const { db } = host
  await host.signIn()
  await host.schedule('checkListingsToday')
  await host.checked()
  assert.deepEqual(
    (await host.runs()).map(({ output }) => JSON.parse(output!)),
    [{ checked: 5, stop: 'browser' }],
  )
  const rows = db.selectFrom('jobApplierListingChecks').select(['jobId', 'result', 'evidence'])
  const seen = await rows.orderBy('jobId').execute()
  assert.ok(seen.every(({ result }) => result === 'unknown'))
  assert.deepEqual(
    seen.map(({ evidence }) => evidence),
    [
      ...['Something went wrong', 'Feed | LinkedIn'],
      ...['The address could not be opened', 'An empty page', 'Something went wrong'],
    ],
  )
  const events = db.selectFrom('jobApplierEvents').select('eventKey')
  assert.deepEqual(await events.execute(), [])
  // All of them are looked at again the day after, and one had its second look today.
  assert.equal((await dueListings(db, Date.now() + 86_400_000)).length, 6)
  assert.deepEqual(await confirmGone(db, { works: false }), { gone: 0, again: null })
  // Applied to in the meantime, so it is left alone. The starred one only gets its mark.
  const { jobId } = laterJob('open')
  await db.deleteFrom('jobApplierApplications').where('jobId', '=', jobId).execute()
  await addApplication(db, jobId, { status: 'Applied', applied: '2026-02-01' })
  assert.deepEqual(await confirmGone(db, { works: true }), { gone: 4, again: null })
  assert.equal((await events.execute()).length, 3)
})

void test('a sign-in page ends the checks of the day', async (t) => {
  const host = await appWithOld(t, {
    [`/jobs/view/${laterJob('untouched').jobId}/`]: { otherwise: '/login' },
  })
  await host.signIn()
  await host.schedule('checkListingsToday')
  await host.checked()
  // The starred one came first. Nothing after the sign-in page was opened.
  const rows = await host.db.selectFrom('jobApplierListingChecks').select('jobId').execute()
  assert.deepEqual(rows, [{ jobId: laterJob('starred').jobId }])
  await host.signIn()
  await host.schedule('checkListingsToday')
  assert.equal((await host.runs()).length, 1)
})

void test('a posting is there when its page shows what was saved', async () => {
  const named = { ...laterJob('open'), title: 'Head of Product' }
  const job = { ...named, text: postingOf(named) }
  const url = `https://www.linkedin.com/jobs/view/${job.jobId}/`
  const elsewhereUrl = 'https://www.linkedin.com/jobs/view/9000000099/'
  const says = (page: object, at = url, original: typeof job | { text: null } = job) =>
    verdictOf({ url: at, title: '', text: '', ...page }, { ...job, ...original })?.result ?? null
  assert.equal(says(laterPage(job, 'open')), 'open')
  assert.equal(says(laterPage(job, 'closed')), 'closed')
  // The posting's own words about applications are not LinkedIn's.
  assert.equal(says(laterPage(job, 'silent')), null)
  const other = { ...job, title: 'Product Specialist', company: 'Quillfen' }
  // Another title, another layout and some other sentences: its text is known again.
  const edited = job.text.replaceAll(/team (?:3|9|17)\./g, 'a new group.')
  assert.equal(says(laterPage(other, 'open', edited)), 'open')
  assert.equal(says({ text: `Jobs\n[1] button "Apply"\n${edited}` }), 'open')
  // LinkedIn folds the end of a long one.
  assert.equal(says(laterPage(other, 'open', edited.slice(0, 900))), 'open')
  assert.equal(says(laterPage(other, 'open')), null)
  assert.equal(says(laterPage({ ...other, company: job.company }, 'open'), elsewhereUrl), null)
  // Nothing was saved to compare, so the title or the employer under its own number has to do.
  const thin = { text: null }
  assert.equal(says(laterPage({ ...job, title: other.title }, 'open'), url, thin), 'open')
  assert.equal(says(laterPage(other, 'open'), url, thin), null)
  for (const page of Object.values(deadPages)) assert.equal(says(page), null)
  const instead = (page: object, at = url) =>
    insteadOf({ url: at, title: '', text: '', ...page }, job.jobId)
  assert.equal(instead(laterPage(other, 'open')), 'Product Specialist · Quillfen')
  // Nothing of a person's feed is kept.
  assert.equal(instead(deadPages.feed, 'https://www.linkedin.com/feed/'), 'Feed | LinkedIn')
  const site = async (missing: number | null, text?: string, at = 'https://jobs.example/1') => {
    const page = text === undefined ? null : { url: at, text }
    const read = () => Promise.resolve({ page, missing })
    return (await elsewhere('https://jobs.example/1', job, read)).result
  }
  assert.equal(await site(410), 'gone')
  assert.equal(await site(null), 'unknown')
  assert.equal(await site(null, 'Head of Product\nApply'), 'open')
  assert.equal(await site(null, 'Head of Product\nThis position has been filled.'), 'closed')
  // It may only need a browser, but an address that leads to other jobs says enough.
  assert.equal(await site(null, 'Loading'), 'unknown')
  assert.equal(await site(null, 'All our jobs', 'https://jobs.example/all'), 'gone')
})

void test('an employer’s page closes only its own job, and only in plain words', () => {
  const job = { ...laterJob('open'), title: 'Head of Product (m/f/d)', text: null }
  const said = (text: string, title = 'Careers') => closedFor({ title, text }, job)
  const { text, title } = closedForm('Head of Product')
  assert.match(said(text!, title)!, /^This opportunity is closed/)
  assert.equal(said('# Head of Product\n[4] button "Closed" (disabled)'), 'Closed')
  assert.ok(said('# This position has been filled.\n# Head of Product\nBerlin'))
  assert.ok(said('# Head of Product\nDiese Stelle ist leider nicht mehr verfügbar.'))
  for (const other of [
    // Another job, a list of them, and a closed one under this job.
    '# Product Specialist\nThis job is closed.',
    '# All jobs\n# Head of Product\nThis job is closed.',
    '# Head of Product\nBerlin\n# Similar jobs\nThis job is closed.\n[5] button "Closed" (disabled)',
    // One can still apply, or it is only a condition.
    '# Head of Product\nThis job is closed.\n[6] link "Apply now" (https://careers.example/8)',
    '# Head of Product\nOnce this position is filled, we take the page down.',
    '# Head of Product\nThis position is closed when we found somebody.',
    '# Head of Product\nWe are no longer accepting applications by mail.',
    '# Head of Product\n[7] button "Details" (closed)',
    ...['Something went wrong', '', '# Sign in\nThis job is closed.'],
  ])
    assert.equal(said(other), null, other)
})

void test('cards, listings and places are read as LinkedIn writes them', () => {
  const parts = ['Head of Product (m/f/d) (Verified job)\nHead of Product (m/f/d) ', 'Quillfen']
  assert.deepEqual(cardOf([...parts, 'Berlin (On-site)', 'Posted 5 days ago'].join('\n\n')), {
    ...{ title: 'Head of Product (m/f/d)', company: 'Quillfen' },
    ...{ place: 'Berlin', workplace: 'onsite' },
  })
  assert.equal(cardOf('Next'), null)
  const fits = (title: string, role: string, exclude: string[] = []) =>
    titleReason(title, { roles: [role], exclude, workplaces: [] }) === null
  assert.ok(fits('Vice President of Product Management, Stores', 'VP of Product'))
  assert.ok(fits('SVP Product', 'Senior Vice President of Product'))
  assert.ok(fits('Chief Product Officer', 'CPO') && fits('CPO', 'Chief Product Officer'))
  assert.ok(!fits('VP Product', 'Senior Vice President of Product'))
  assert.ok(!fits('Product Lead', 'VP of Product'))
  assert.ok(!fits('VP Product', 'VP of Product', ['Vice President']))
  const text =
    'Head of Product\nBerlin, Berlin, Germany · Reposted 2 weeks ago · 9 people\n[4] link "Remote"\n# About the job\nText'
  assert.deepEqual(listingOf({ title: 'Head of Product | B2B | Quillfen | LinkedIn', text }), {
    ...{ title: 'Head of Product | B2B', company: 'Quillfen', place: 'Berlin, Berlin, Germany' },
    ...{ age: 'Reposted 2 weeks ago', workplace: 'remote' },
  })
  const names = ['Berlin, Connecticut, United States', 'Berlin, Berlin, Germany']
  assert.equal(placeAmong('berlin, germany', names), names[1])
  assert.equal(placeAmong('Berlin, CT', names), names[0])
  // A name alone is the major city, whatever comes first. With a country it must fit one place.
  assert.equal(placeAmong('Berlin', names), names[1])
  const stockholm = 'Stockholm, Stockholm County, Sweden'
  assert.equal(placeAmong('Stockholm', ['Stockholm, Maine, United States', stockholm]), stockholm)
  const towns = ['Springfield, Illinois, United States', 'Springfield, Missouri, United States']
  assert.equal(placeAmong('Springfield', towns), towns[0])
  assert.equal(placeAmong('Springfield, United States', towns), null)
  // Places searched before are not the whole list. They settle a major city or a full name only.
  const clear = (wanted: string) => names.concat(towns).filter((name) => isClear(wanted, name))
  assert.deepEqual(clear('Springfield, United States'), [names[1]])
  assert.deepEqual(clear(towns[0]), [names[1], towns[0]])
  const why = (place: string, workplace: 'remote' | null, workplaces: ('remote' | 'onsite')[]) =>
    placeReason({ place, workplace }, names[1], { workplaces })
  assert.equal(why('Germany', 'remote', ['remote']), null)
  assert.equal(why('Petershagen-Eggersdorf', 'remote', ['remote']), null)
  assert.match(why('Germany', null, ['remote'])!, /only Germany/)
  assert.match(why('United States', 'remote', [])!, /not near Berlin/)
  const search = { targets: [], locations: ['Berlin'], workplaces: [], exclude: [], queries: ['x'] }
  const [{ url }] = linkedInSearches(search as never, new Map([['berlin', '101']]))
  assert.match(url, /location=Berlin&geoId=101$/)
})
