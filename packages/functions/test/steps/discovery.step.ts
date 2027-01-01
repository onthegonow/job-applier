import assert from 'node:assert/strict'
import { pikkuScenarioStep } from '#pikku/scenarios'
import {
  listingOf,
  listings,
  order,
  starRead,
  starRaises,
} from '../lib/fixtures/areas/discovery.js'
import { found, onlyPosted, searchPlaces } from '../lib/fixtures/areas/job-search.js'
import type { AskedJob } from '../lib/fixtures/flows/answers.js'
import { eventually, page, plugin, put } from '../lib/fixtures/flows/calls.js'
import { assistantFor } from './assistant.step.js'

/**
 * The posting without any known factor has no total. The search estimates it by its title:
 * 70 × 4 / 5 for the fit and 20 for the place. The assistant's own fit of 2 then gives 48.
 */
const [estimate, rated] = [76, 48]
const preferences = { salary: 'At least €100,000 a year', location: 'Germany' }

type Page = ReturnType<typeof page>
const tracked = async ({ post }: Page) => (await post('/editor/tracker', {})).jobs
const readScores = async () =>
  (await plugin().tool<{ jobs: { scored: number; waiting: number } }>('readSearchPriorities')).jobs

export const hasNoOwnWeights = pikkuScenarioStep<void, { weights: null }>({
  name: 'hasNoOwnWeights',
  description: 'has no weights of their own in a file, so the search gives them',
  default: async () => {
    put('app/local/profile.json', 'null')
    return { weights: null }
  },
})

/** How many jobs the tracker has, and how many of them get a score. */
export type JobsBefore = { jobs: number; toScore: number }

export const ranksWhatMatters = pikkuScenarioStep<void, JobsBefore>({
  name: 'ranksWhatMatters',
  description: 'ranks what matters in a job',
  virtualUser: true,
  default: async (_services, _data, { scenarioStep }) => {
    const app = page(scenarioStep)
    await plugin().tool('saveSearchPriorities', { ranking: order, preferences })
    // The settings page shows that order. Saving it there keeps what they said in the chat.
    const { ranking } = await app.post('/search/priorities/read', {})
    assert.deepEqual(ranking?.order, order)
    const saved = await app.post('/search/priorities/save', { ranking: order, doesNotMatter: [] })
    assert.deepEqual(saved.preferences, preferences)
    const jobs = await eventually('the posting of the data folder', async () => {
      const jobs = await tracked(app)
      return jobs.some(({ id }) => id === '42') && jobs
    })
    // The posting that is there already gets its score with the new ones, or before them once
    // nothing has changed for a while.
    const { scoring } = await app.post('/search/targets/read', {})
    assert.ok(scoring)
    // Those they applied to get one too, for the others to be compared with.
    const open = jobs.filter(
      ({ status, applied, hiddenFromTracker }) =>
        !hiddenFromTracker && (!!applied || !['Rejected', 'Closed'].includes(status)),
    )
    return { jobs: jobs.length, toScore: open.length }
  },
})

export type Batch = { batchId: string }
export type FoundJobs = Batch & { jobIds: string[] }

export const takesInThePostings = pikkuScenarioStep<void, Batch>({
  name: 'takesInThePostings',
  description: 'gives the captured postings to the app’s form',
  virtualUser: true,
  default: async (_services, _data, { scenarioStep }) => {
    const app = page(scenarioStep)
    const { batchId, path } = await app.post('/scout/intakes', {})
    // The page opens it at the address of the API itself.
    const link = path.replace(/^\/api\//, '/')
    const form = await app.request('GET', link)
    assert.equal(form.status, 200)
    assert.match(String(form.body), /<form method="post">.*<textarea name="jobs"/s)
    const postings = listings.map(({ posting }) => posting)
    const saved = await app.submit(link, { jobs: JSON.stringify(postings) })
    assert.match(saved.body, new RegExp(`Saved ${postings.length} postings to ${batchId}`))
    return { batchId }
  },
})

export const savesTheBatch = pikkuScenarioStep<Batch, FoundJobs>({
  name: 'savesTheBatch',
  description: 'has the postings saved to the list of jobs',
  virtualUser: true,
  default: async (_services, { batchId }, { scenarioStep }) => {
    const { post, request } = page(scenarioStep)
    const { runId } = await post('/job-applier/runs/discovery', { batchId })
    type Run = {
      status: string
      error?: string
      output?: { jobIds: string[] }
    }
    const run = await eventually('the discovery run', async () => {
      const now = (await request('GET', '/job-applier/runs/' + runId)).body as Run
      assert.notEqual(now.status, 'failed', String(now.error))
      return now.status === 'completed' && now
    })
    const { jobIds } = run.output!
    assert.equal(new Set(jobIds).size, listings.length)
    return { batchId, jobIds }
  },
})

/** Each question that was answered, as JSON: the jobs in it, and what matters to the person. */
export type AskedScores = { asked: string[] }
type AskedQuestion = { jobs: AskedJob[]; preferences: object }

export const scoresTheJobs = pikkuScenarioStep<{ scored: number; again: number }, AskedScores>({
  name: 'scoresTheJobs',
  description: 'scores the jobs, until every one has its score',
  virtualUser: true,
  // How many jobs the app puts in one question depends on what is saved by then.
  default: async (_services, { scored, again }) => {
    const { assistant, notes } = assistantFor(['score jobs'])
    const jobsAsked = () => notes.flatMap((note) => (JSON.parse(note) as { jobs: object[] }).jobs)
    await eventually(`${scored} scores`, async () => {
      await assistant.work()
      const now = await readScores()
      return now.scored === scored && !now.waiting && jobsAsked().length >= again
    })
    return { asked: notes }
  },
})

export const findsTheJobsListed = pikkuScenarioStep<
  FoundJobs & AskedScores & JobsBefore,
  { listed: number }
>({
  name: 'findsTheJobsListed',
  description: 'finds the new jobs in the list with their scores, each asked about once',
  virtualUser: true,
  default: async (_services, { jobIds, asked, jobs: before }, { scenarioStep }) => {
    const jobs = await tracked(page(scenarioStep))
    assert.equal(jobs.length, before + listings.length)
    for (const [i, { posting, review, total, scores: factors }] of listings.entries()) {
      const job = jobs.find(({ id }) => id === jobIds[i])!
      const [company] = posting.header.split('\n')
      assert.deepEqual([job.company, job.title, job.url], [company, posting.title, posting.url])
      assert.deepEqual(
        [job.status, job.downloaded, job.hiddenFromTracker],
        ['New', true, undefined],
      )
      assert.deepEqual([job.triage?.total, job.triage?.factors], [total, factors], posting.title)
      assert.deepEqual([job.score, job.preliminary], total ? [total, false] : [estimate, true])
      assert.equal(job.location, review.location)
      // Of what the assistant quotes, only the words that are in the posting stay.
      assert.deepEqual(
        job.triage?.staying?.facts.map(({ kind }) => kind),
        ['team'],
      )
    }
    // The assistant had each posting whole, with its place, and every one once.
    const questions = asked.map((each) => JSON.parse(each))
    const given: AskedJob[] = []
    for (const { jobs, ...more } of questions) {
      assert.deepEqual(more.preferences, preferences)
      given.push(...(jobs as AskedJob[]).filter(({ jobId }) => jobIds.includes(jobId)))
    }
    assert.deepEqual(given.map(({ jobId }) => jobId).sort(), [...jobIds].sort())
    for (const { company, title, location, posting } of given) {
      const listing = listingOf(company, title)!
      assert.equal(location, listing.review.location)
      assert.equal(posting?.replace(/\s+/g, ' '), listing.posting.body.replace(/\s+/g, ' ').trim())
    }
    return { listed: jobs.length }
  },
})

export const sameBatchChangesNothing = pikkuScenarioStep<
  { before: string[]; now: string[]; scored: number; listed: number },
  { listed: number }
>({
  name: 'sameBatchChangesNothing',
  description: 'the same batch again gives the same jobs and scores',
  default: async (_services, { before, now, scored, listed }, { scenarioStep }) => {
    assert.deepEqual(now, before)
    assert.deepEqual(await readScores(), { scored, waiting: 0 })
    assert.equal((await tracked(page(scenarioStep))).length, listed)
    return { listed }
  },
})

export const archivesAndRestores = pikkuScenarioStep<FoundJobs, { restored: string }>({
  name: 'archivesAndRestores',
  description: 'archives a job, finds it among the archived ones and takes the archive back',
  virtualUser: true,
  default: async (_services, { jobIds: [jobId] }, { scenarioStep }) => {
    const app = page(scenarioStep)
    const job = async () => (await tracked(app)).find(({ id }) => id === jobId)!
    const set = async (reason: 'not_a_fit' | null) =>
      app.post('/editor/tracker/archive', {
        jobs: [{ jobId, version: (await job()).version }],
        reason,
      })
    const before = await job()
    assert.deepEqual(await set('not_a_fit'), { changed: 1 })
    assert.equal((await job()).archived?.reason, 'not_a_fit')
    await set(null)
    const { hiddenFromTracker, standing, score } = await job()
    assert.deepEqual([hiddenFromTracker, standing, score], [false, before.standing, before.score])
    return { restored: jobId }
  },
})

export const starsAndTakesItBack = pikkuScenarioStep<FoundJobs, { learned: string }>({
  name: 'starsAndTakesItBack',
  description: 'stars a job, sees what the app took from it in other scores, and takes that back',
  virtualUser: true,
  default: async (_services, { jobIds }, { scenarioStep }) => {
    // The one at the end of the track, where the score said no.
    const [other, starred] = [jobIds[1], jobIds[5]]
    const app = page(scenarioStep)
    /** The two jobs, in one look at the list. */
    const look = async () => {
      const jobs = await tracked(app)
      return [starred, other].map((id) => jobs.find((each) => each.id === id)!)
    }
    const star = (version: number, selected: boolean) =>
      app.post('/editor/tracker/change', { jobId: starred, version, patch: { selected } })
    const before = await look()
    await star(before[0].version, true)
    const { assistant } = assistantFor(['read the star', 'apply the sentence'])
    const after = await eventually('the sentence in the scores', async () => {
      await assistant.work()
      if (!assistant.names().includes('apply the sentence')) return false
      const now = await look()
      return now[0].learned && now[1].triage?.factors.location.score === starRaises && now
    })
    const { learned, triage } = after[0]
    const [{ text }] = starRead.sentences
    assert.deepEqual(
      [learned?.state, learned?.despite, learned?.because, learned?.sentences.map((s) => s.text)],
      ['read', starRead.despite, starRead.because, [text]],
    )
    assert.deepEqual(triage?.change?.causes, ['choice'])
    for (const [i, { score }] of after.entries()) assert.ok(score! > before[i].score!)
    const { rules } = await app.post('/editor/rules/list', {})
    const rule = rules.find(({ factor }) => factor === 'location')!
    assert.deepEqual([rule.text, rule.status], [text, 'on'])
    assert.deepEqual(rule.support, [{ jobId: starred, decisions: 1 }])

    // One press, and every score is what it was, without a question.
    const wrong = { choiceId: learned!.choiceId, factors: [], note: '' }
    assert.deepEqual(await app.post('/search/choices/correct', wrong), { state: 'refused' })
    const back = await look()
    assert.deepEqual(
      back.map(({ score }) => score),
      before.map(({ score }) => score),
    )
    await star(back[0].version, false)
    assert.equal((await look())[0].learned, undefined)
    return { learned: text }
  },
})

export const writesNotesOnThePostings = pikkuScenarioStep<FoundJobs, { reviewed: number }>({
  name: 'writesNotesOnThePostings',
  description: 'writes notes on each posting, with the pay and the way of working',
  virtualUser: true,
  default: async (_services, { batchId, jobIds }, { scenarioStep }) => {
    const reviews = Object.fromEntries(listings.map(({ review }, i) => [jobIds[i], review]))
    const { reviewedIds } = await page(scenarioStep).post('/scout/review', { batchId, reviews })
    assert.deepEqual([...reviewedIds].sort(), [...jobIds].sort())
    return { reviewed: reviewedIds.length }
  },
})

export const findsTheNotesInTheList = pikkuScenarioStep<FoundJobs & AskedScores, { jobs: number }>({
  name: 'findsTheNotesInTheList',
  description: 'finds the pay and the new scores in the list, each asked about once more',
  virtualUser: true,
  default: async (_services, { jobIds, asked }, { scenarioStep }) => {
    const questions = asked.map((each) => JSON.parse(each) as AskedQuestion)
    for (const each of questions) assert.deepEqual(each.preferences, preferences)
    const again = questions.flatMap(({ jobs }) => jobs)
    assert.equal(again.length, listings.length)
    const jobs = await tracked(page(scenarioStep))
    for (const [i, { review, total }] of listings.entries()) {
      const job = jobs.find(({ id }) => id === jobIds[i])!
      assert.deepEqual([job.compensation, job.status], [review.pay ?? null, 'New'])
      assert.equal(job.score, total ?? rated)
      assert.equal(job.triage?.total, total)
    }
    return { jobs: again.length }
  },
})

export const namesATrack = pikkuScenarioStep<void, { trackId: string }>({
  name: 'namesATrack',
  description: 'tells the main chat about one direction of the search',
  virtualUser: true,
  default: async () => {
    const goal = 'Lead a product that people use every week. The role leads, not the industry.'
    const { tracks } = await plugin().tool<{ tracks: { trackId: string }[] }>('saveTrack', {
      ...{ name: 'Product lead', goal },
    })
    return { trackId: tracks[0].trackId }
  },
})

export const findsJobsInTheTrack = pikkuScenarioStep<
  FoundJobs & { trackId: string },
  { compared: number }
>({
  name: 'findsJobsInTheTrack',
  description: 'finds the jobs in the track, each with its place by its score',
  virtualUser: true,
  default: async (_services, { jobIds, trackId }, { scenarioStep }) => {
    const { jobs, tracks } = await page(scenarioStep).post('/editor/tracker', {})
    assert.deepEqual(tracks, [{ trackId, name: 'Product lead' }])
    const compared = jobs
      .filter(({ standing }) => standing.track === trackId && standing.place !== null)
      .sort((a, b) => a.standing.place! - b.standing.place!)
    const rated = jobIds.filter((id) => jobs.find((job) => job.id === id)?.triage?.total != null)
    for (const id of rated) assert.ok(compared.some((job) => job.id === id))
    for (const [i, { standing, triage }] of compared.entries()) {
      assert.deepEqual([standing.place, standing.of], [i + 1, compared.length])
      assert.ok(triage!.total! <= (compared[i - 1]?.triage?.total ?? 100))
      assert.equal(standing.reason, 'Synthetic reason for the track.')
    }
    return { compared: compared.length }
  },
})

export const searchesNow = pikkuScenarioStep<void, { added: number }>({
  name: 'searchesNow',
  description: 'presses “Search now” twice, and finds the new jobs of one search in the list',
  virtualUser: true,
  default: async (_services, _data, { scenarioStep }) => {
    const app = page(scenarioStep)
    await app.post('/browser/setup', { use: 'background' })
    await app.post('/onboarding/search/save', {
      ...{ locations: [searchPlaces.berlin], workplaces: ['hybrid', 'remote'] },
      exclude: ['Intern'],
    })
    const before = (await tracked(app)).length
    const first = await app.post('/search/run/start', {})
    const second = await app.post('/search/run/start', {})
    assert.deepEqual([first.started, second.started], [true, false])
    assert.equal(second.run.runId, first.run.runId)
    const run = await eventually('the search to end', async () => {
      const { run } = await app.post('/search/run/read', {})
      return run?.state !== 'running' && run
    })
    assert.deepEqual(
      [run.state, run.summary],
      ['done', 'Job search: 2 new jobs added (Berlin, Berlin, Germany: 2).'],
    )
    const jobs = await tracked(app)
    assert.equal(jobs.length, before + run.added)
    for (const { id, company } of [found.first, found.second])
      assert.equal(jobs.find((job) => job.id === String(id))?.company, company)
    const { done } = await app.post('/editor/actions', {})
    assert.ok(done.some(({ summary }) => summary === run.summary))
    return { added: run.added }
  },
})

export const learnsWhoHires = pikkuScenarioStep<AskedScores, { client: string }>({
  name: 'learnsWhoHires',
  description:
    'says for whom a company only posted a job, which is then listed and scored with that',
  virtualUser: true,
  default: async (_services, { asked }, { scenarioStep }) => {
    const { assistant, notes } = assistantFor(['score jobs'])
    // The reading can come before the first score of that job, or after it and ask for another.
    const jobs = await eventually('who hires', async () => {
      await assistant.work()
      const told = [...asked, ...notes].some((note) => note.includes('"postedBy"'))
      return told && !(await readScores()).waiting && tracked(page(scenarioStep))
    })
    const [job, ...others] = jobs.filter(({ postedFor }) => postedFor)
    const client = 'a mapping lab'
    assert.deepEqual([job.id, others.length], [String(found.second.id), 0])
    assert.deepEqual(job.postedFor, { client, named: false, quote: onlyPosted, byPerson: false })
    return { client }
  },
})
