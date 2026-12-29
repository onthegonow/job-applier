// What a search for jobs has done so far. Pikku's run is the only record of it: each step's result
// says what it found, so nothing here keeps a state of its own.
import type { Kysely } from 'kysely'
import type { z } from 'zod'
import type { DB } from '#job-db/schema.gen.js'
import type { SingletonServices } from '#pikku/function'
import { ConflictError } from '#pikku/error'
import { placeKey, searchWords } from '../job-applier/job-search.js'
import { readJobSearch } from '../job-applier/onboarding.js'
import type { JobSearch } from '../job-applier/onboarding.schemas.js'
import { hasEnded } from '../lib/start-once.js'
import { browserChoice } from '../services/background-browser.js'
import {
  FindPlaceInput,
  FoundPlace,
  type JobSearchRun,
  type PlaceSearch,
  OpenedJob,
  OpenJobInput,
  SavedJob,
  SearchedPlace,
  SearchForJobsInput,
  SearchForJobsResult,
  SearchPlaceInput,
  type SearchStop,
} from './job-search-run.schemas.js'
import { sameJob } from './listing-text.js'

type Runs = Pick<
  NonNullable<SingletonServices['workflowRunService']>,
  'listRuns' | 'getRun' | 'getRunSteps'
>
type Run = NonNullable<Awaited<ReturnType<Runs['getRun']>>>
type Place = z.infer<typeof PlaceSearch>

export const searchWork = {
  workflow: 'searchForJobs',
  key: 'job-search',
  again: 'when-finished',
} as const
export const searchEventKey = (runId: string) => 'job-search:' + runId

const stops: Record<SearchStop, string> = {
  sign_in:
    'Job Applier’s browser is signed out of LinkedIn. Sign in under Settings, then search again.',
  limit: 'LinkedIn asked for a pause or a check. Wait some hours, then search again.',
  browser:
    'Job Applier’s browser could not be used. Close its window if it is open in front, check it under Settings, then search again.',
}
export const stopWords = (stop: SearchStop) => stops[stop]
const unreadPage = 'Some of LinkedIn’s pages could not be read. Search again later.'
const unsaved = (title: string, company: string) =>
  `Job Applier found “${title}” at ${company} but could not save it. This is a fault in Job Applier, not at LinkedIn. Report it with “Report a bug”, then search again later.`
const cutOff = 'The search was interrupted here. Search again.'

/** The words to search for. A link the person gave only lends its keywords. */
export const wordsToSearch = (search: JobSearch) => [
  ...new Set(
    searchWords(search).flatMap((words) =>
      URL.canParse(words) ? (new URL(words).searchParams.get('keywords') ?? []) : words,
    ),
  ),
]
/** The same place written twice is one place. */
export const differentPlaces = (places: string[]) => [
  ...new Map(places.map((place) => [placeKey(place), place])).values(),
]

/** The saved places, or the ones asked for. Throws what the person has to do first. */
export async function placesToSearch(db: Kysely<DB>, asked?: string[]) {
  const search = await readJobSearch(db)
  if (!search || !search.roles.length || !wordsToSearch(search).length)
    throw new ConflictError('Save the job search first: the roles and places to look for.')
  const places = differentPlaces(asked ?? search.locations)
  if (!places.length)
    throw new ConflictError('Add at least one place to the job search first, with its country.')
  const { use, linkedin } = await browserChoice(db)
  if (use !== 'background')
    throw new ConflictError(
      'This search works in Job Applier’s own browser only. Choose that browser under Settings first.',
    )
  if (linkedin === 'signed_out') throw new ConflictError(stops.sign_in)
  return places
}

/** The run and the ones it goes on from, oldest first. */
async function chainOf(runs: Runs, run: Run) {
  const chain = [run]
  for (let after = run.input?.after; after; after = chain[0].input?.after) {
    const earlier = await runs.getRun(String(after))
    if (!earlier) break
    chain.unshift(earlier)
  }
  return chain
}

const empty = (place: string): Place => ({
  ...{ place, name: null, state: 'waiting', problem: null },
  ...{ found: 0, alreadyTracked: 0, skipped: [], added: [] },
})

async function placesOf(runs: Runs, chain: Run[]) {
  const seen = new Map<string, Map<string, z.infer<typeof SearchedPlace>['seen'][number]>>()
  const places = new Map<string, Place>()
  const opened = new Map<string, Set<string>>()
  let last: string | null = null
  for (const run of chain) {
    last = null
    for (const place of SearchForJobsInput.parse(run.input).places) {
      // A place that is searched again starts without its old problem.
      const known = places.get(place) ?? empty(place)
      places.set(place, { ...known, state: 'waiting', problem: null })
    }
    for (const { rpcName, data, result, status } of await runs.getRunSteps(run.id)) {
      const input = data as { place?: string } | undefined
      const place = input?.place === undefined ? undefined : places.get(input.place)
      if (!place) continue
      last = place.place
      const jobs = seen.get(last) ?? new Map()
      seen.set(last, jobs)
      if (status === 'failed' && rpcName === 'saveSearchedJob') {
        const { job } = OpenJobInput.pick({ job: true }).parse(data)
        place.problem = unsaved(job.title, job.company)
        jobs.set(sameJob(job), { ...job, tracked: false, reason: 'Job Applier could not save it.' })
      } else if (status === 'failed') place.problem ??= unreadPage
      if (status !== 'succeeded') continue
      if (rpcName === 'findSearchPlace') {
        const { name, problem } = FoundPlace.parse(result)
        place.name = name
        if (problem) Object.assign(place, { problem, state: 'needs_person' })
      }
      if (rpcName === 'searchJobPlace') {
        const answer = SearchedPlace.parse(result)
        for (const job of answer.seen) if (!jobs.has(sameJob(job))) jobs.set(sameJob(job), job)
        place.problem ??= answer.problem
      }
      if (rpcName === 'openSearchedJob' && OpenedJob.parse(result).found) continue
      if (rpcName === 'openSearchedJob' || rpcName === 'saveSearchedJob') {
        const { job } = OpenJobInput.pick({ job: true }).parse(data)
        const { tracked, reason } = OpenedJob.partial({ found: true }).parse(result)
        const { added } = SavedJob.partial().parse(result)
        const ids = opened.get(last) ?? new Set()
        opened.set(last, ids.add(job.jobId))
        if (added && !place.added.some(({ jobId }) => jobId === added.jobId))
          place.added.push(added)
        jobs.set(sameJob(job), { ...job, tracked, reason })
      }
    }
  }
  for (const place of places.values()) {
    const jobs = [...(seen.get(place.place)?.values() ?? [])]
    const added = new Set(place.added.map(sameJob))
    place.found = jobs.length
    // A search that goes on after a crash finds its own jobs in the tracker.
    place.alreadyTracked = jobs.filter((job) => job.tracked && !added.has(sameJob(job))).length
    place.skipped = jobs.flatMap(({ title, company, place, reason }) =>
      reason ? [{ title, company, place, reason }] : [],
    )
  }
  return { places: [...places.values()], opened, last }
}

const count = (added: number) =>
  added === 0 ? 'No new jobs' : added === 1 ? '1 new job added' : `${added} new jobs added`

/** The search as this run and the ones before it left it. */
export async function readRun(runs: Runs, run: Run): Promise<JobSearchRun> {
  const chain = await chainOf(runs, run)
  const { places, last } = await placesOf(runs, chain)
  const ended = hasEnded(run.status)
  const output = run.status === 'completed' ? SearchForJobsResult.safeParse(run.output).data : null
  const stop = output?.stop ?? null
  const reached = places.findIndex(({ place }) => place === last)
  for (const [i, place] of places.entries()) {
    if (place.state === 'needs_person') continue
    if (place.problem) place.state = 'failed'
    else if (output && !stop) place.state = 'done'
    else if (i < reached) place.state = 'done'
    else if (i === reached)
      if (!ended) place.state = 'searching'
      else if (stop) Object.assign(place, { state: 'needs_person', problem: stops[stop] })
      else Object.assign(place, { state: 'failed', problem: cutOff })
  }
  const added = places.reduce((sum, place) => sum + place.added.length, 0)
  const needs = !!stop || places.some(({ state }) => state === 'needs_person')
  const steps = ended ? [] : await runs.getRunSteps(run.id)
  const state = !ended
    ? 'running'
    : !output || (!needs && places.every((place) => place.state === 'failed'))
      ? 'failed'
      : needs
        ? 'needs_person'
        : 'done'
  return {
    runId: run.id,
    state,
    waiting:
      !ended && (run.status !== 'running' || !steps.some((s) => s.rpcName === 'planJobSearch')),
    startedAt: new Date(chain[0].createdAt).getTime(),
    endedAt: ended ? new Date(run.updatedAt).getTime() : null,
    current: ended ? null : last,
    added,
    stop,
    summary: summaryOf(places, stop),
    places,
  }
}

function summaryOf(places: Place[], stop: SearchStop | null) {
  const total = places.reduce((sum, place) => sum + place.added.length, 0)
  const each = places
    .filter((place) => place.added.length)
    .map((place) => `${place.name ?? place.place}: ${place.added.length}`)
  const problems = places.flatMap(({ place, problem }) =>
    problem && !(stop && problem === stops[stop]) ? [`${place}: ${problem}`] : [],
  )
  return [
    `Job search: ${count(total)}${each.length ? ` (${each.join('; ')})` : ''}.`,
    ...(stop ? [stops[stop]] : []),
    ...problems,
  ].join(' ')
}

/** The newest search, or null. */
export async function newestRun(runs: Runs) {
  const [run] = await runs.listRuns({ workflowName: searchWork.workflow, limit: 1 })
  return run ?? null
}

/** The searches of each place, and what an interrupted run already did there. */
export async function planOf(db: Kysely<DB>, runs: Runs, runId: string, asked: string[]) {
  const search = await readJobSearch(db)
  if (!search) throw new Error('The job search was deleted.')
  const run = await runs.getRun(runId)
  if (!run) throw new Error('This run is gone.')
  const { places, opened } = await placesOf(runs, await chainOf(runs, run))
  const words = wordsToSearch(search)
  return {
    places: asked.map((place) => ({
      place,
      opened: [...(opened.get(place) ?? [])],
      added: places.find((each) => each.place === place)?.added.map(({ jobId }) => jobId) ?? [],
      searches: words.map((each, i) => ({ id: `search ${i + 1} in ${place}`, words: each })),
    })),
  }
}

/** Tells the main thread and the tray how a search ended, once. */
export const announce = (db: Kysely<DB>, runId: string, summary: string) =>
  db
    .insertInto('jobApplierEvents')
    .values({
      ...{ eventKey: searchEventKey(runId), jobId: null, kind: searchWork.workflow },
      ...{ summary, occurredAt: Date.now() },
    })
    .onConflict((c) => c.column('eventKey').doNothing())
    .execute()

/** Words for a search that is about to end, whose run does not say so yet. */
export async function closingSummary(runs: Runs, runId: string, stop: SearchStop | null) {
  const run = await runs.getRun(runId)
  if (!run) throw new Error('This run is gone.')
  const { places } = await placesOf(runs, await chainOf(runs, run))
  return {
    summary: summaryOf(places, stop),
    added: places.reduce((sum, place) => sum + place.added.length, 0),
  }
}

/** How often a search that was cut off goes on by itself. */
const mostTries = 3

/**
 * A search whose run ended without telling anyone was cut off, for example by a crash that used up
 * a step's attempts. Gives what is left of it, or null when there is nothing to do.
 */
export async function cutOffSearch(db: Kysely<DB>, runs: Runs) {
  const run = await newestRun(runs)
  if (!run || run.status !== 'failed') return null
  const told = await db
    .selectFrom('jobApplierEvents')
    .select('eventKey')
    .where('eventKey', '=', searchEventKey(run.id))
    .executeTakeFirst()
  if (told) return null
  const { places, limit } = SearchForJobsInput.parse(run.input)
  const chain = await chainOf(runs, run)
  const { last } = await placesOf(runs, chain)
  const left = places.slice(Math.max(0, last === null ? 0 : places.indexOf(last)))
  return { run, again: chain.length < mostTries ? { places: left, limit, after: run.id } : null }
}
