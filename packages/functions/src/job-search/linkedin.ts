// The browser work of `searchForJobs`, in Job Applier's own browser. Plain code, because results and
// listings always have the same parts. It only reads LinkedIn: it opens pages, looks up a place in
// the page's own search box and expands text. Every step opens its page anew, so one that was cut
// off can run again.
import type { Kysely } from 'kysely'
import type { z } from 'zod'
import type { DB } from '#job-db/schema.gen.js'
import { linkedInSearch } from '../job-applier/job-search.js'
import { linkedIn, onlyReads } from '../job-applier/browser-steps.js'
import { readJobSearch } from '../job-applier/onboarding.js'
import type { JobSearch } from '../job-applier/onboarding.schemas.js'
import { archiveIntake, newIntake, receiveIntake } from '../job-applier/scout.js'
import { trackedJobs } from '../job-applier/tracked-jobs.js'
import { importJobs } from '../job-applier/tracker.js'
import {
  browserChoice,
  NeedsPerson,
  type BackgroundBrowser,
  type Leave,
  type PageView,
} from '../services/background-browser.js'
import type {
  FindPlaceInput,
  FoundPlace,
  SavedJob,
  SaveJobInput,
  SearchedPlace,
  SearchPlaceInput,
  SearchStop,
} from './job-search-run.schemas.js'
import {
  cardOf,
  controlsIn,
  honoured,
  listingOf,
  placeAmong,
  placeReason,
  refusesUs,
  sameJob,
  searchedPlace,
  titleReason,
  workplaceNames,
  workplaceReason,
  type Card,
} from './listing-text.js'
import { knownPlace, rememberPlace } from './places.js'

type Services = { kysely: Kysely<DB>; backgroundBrowser: BackgroundBrowser }
/** Result pages that are read for one search. */
const pages = 3
const perPage = 25
/** Looks at a page that is not complete yet, a second or more apart. */
const looks = 8

const leaveOf = (runId: string): Leave => ({ tab: runId, goes: linkedIn })
class Refused extends Error {}

/** Does the browser work of one step, or says what the person has to do first. */
async function unlessStopped<T>(
  { kysely, backgroundBrowser }: Services,
  work: () => Promise<T>,
): Promise<T | { stop: SearchStop }> {
  if (!(await backgroundBrowser.inUse())) return { stop: 'browser' }
  try {
    return await work()
  } catch (error) {
    if (error instanceof Refused) return { stop: 'limit' }
    if (!(error instanceof NeedsPerson)) throw error
    const { linkedin } = await browserChoice(kysely)
    return { stop: linkedin === 'signed_out' ? 'sign_in' : 'browser' }
  }
}

/** Reads the page until it is complete. Null when it never is. */
async function complete<T>(
  browser: BackgroundBrowser,
  leave: Leave,
  first: PageView,
  read: (page: PageView) => T | null | Promise<T | null>,
): Promise<T | null> {
  let page = first
  for (let look = 1; look <= looks; look++) {
    const found = await read(page)
    if (found !== null) return found
    if (look < looks) page = await browser.wait(leave)
  }
  if (refusesUs(page)) throw new Refused()
  return null
}

/** Clicks what only reads. Null when it is gone or its words say that it does more. */
async function press(browser: BackgroundBrowser, leave: Leave, ref: number) {
  const control = await browser.describe(leave, ref)
  return control && onlyReads(control) ? browser.click(leave, ref, control) : null
}

const geoIdIn = (url: string | null) =>
  /^\d+$/.exec((url && URL.canParse(url) && new URL(url).searchParams.get('geoId')) || '')?.[0] ??
  null

/** Every control below the place's own box that names a place, by its name. */
const suggestionsIn = (text: string) =>
  controlsIn(text).filter(
    ({ role, name }) => ['link', 'option', 'button'].includes(role) && name.includes(','),
  )

/**
 * LinkedIn's number for a place. It is asked for once, in the search page's own box, and then
 * remembered. A name that several places have is left to the person.
 */
export async function findPlace(
  services: Services,
  { runId, place }: z.infer<typeof FindPlaceInput>,
): Promise<z.infer<typeof FoundPlace>> {
  const { kysely: db, backgroundBrowser: browser } = services
  const none = { name: null, geoId: null, problem: null, stop: null }
  const known = await knownPlace(db, place)
  if (known) return { ...none, ...known }
  const unread = {
    ...none,
    problem: `LinkedIn’s search did not let Job Applier look up “${place}”. Try again later.`,
  }
  const result = await unlessStopped(services, async () => {
    const leave = leaveOf(runId)
    const start = await browser.open(leave, linkedInSearch)
    const button = await complete(browser, leave, start, ({ text }) => searchedPlace(text))
    const opened = button && (await press(browser, leave, button.ref))
    if (!opened) return unread
    const boxIn = ({ text }: PageView) =>
      controlsIn(text).find(
        ({ role, name }) =>
          /^(?:textbox|combobox|text|search)$/.test(role) && /location/i.test(name),
      ) ?? null
    let box = await complete(browser, leave, opened, boxIn)
    if (!box) return unread
    if (box.notes.includes('filled')) {
      const { text } = await browser.read(leave)
      const clear = controlsIn(text).find(
        ({ role, name }) => role === 'button' && name === 'Clear location',
      )
      const cleared = clear && (await press(browser, leave, clear.ref))
      box = cleared ? boxIn(cleared) : null
      if (!box) return unread
    }
    // The one text this workflow ever types: a place, in the box of the search page.
    if (!(await browser.set(leave, box.ref, place)).field) return unread
    let offered: string[] = []
    const chosen = await complete(browser, leave, await browser.wait(leave), ({ text }) => {
      const suggestions = suggestionsIn(text)
      offered = [...new Set(suggestions.map(({ name }) => name))]
      const name = placeAmong(place, offered)
      return suggestions.find((each) => each.name === name) ?? null
    })
    if (!chosen)
      return {
        ...none,
        problem: offered.length
          ? `LinkedIn offers no single match for “${place}”. It lists ${offered.slice(0, 5).join('; ')}. Write the place with its region and country in your job search.`
          : `LinkedIn knows no place called “${place}”. Check its spelling in your job search.`,
      }
    const { href } = (await browser.describe(leave, chosen.ref)) ?? { href: null }
    const page = await press(browser, leave, chosen.ref)
    const geoId =
      geoIdIn(href) ?? (page && (await complete(browser, leave, page, ({ url }) => geoIdIn(url))))
    if (!geoId) return unread
    await rememberPlace(db, place, chosen.name, geoId)
    return { ...none, name: chosen.name, geoId }
  })
  return 'name' in result ? result : { ...none, ...result }
}

/** The jobs that need no second look: every tracked one, hidden ones included. */
async function known(db: Kysely<DB>) {
  const rows = await trackedJobs(db).execute()
  return { ids: new Set(rows.map(({ jobId }) => jobId)), names: new Set(rows.map(sameJob)) }
}
async function savedSearch(db: Kysely<DB>): Promise<JobSearch> {
  const search = await readJobSearch(db)
  if (!search) throw new Error('The job search was deleted.')
  return search
}

type ShownCard = Card & { ref: number }
async function cardsOn(browser: BackgroundBrowser, leave: Leave, { text }: PageView) {
  const cards: ShownCard[] = []
  for (const { ref, role, name } of controlsIn(text)) {
    if (role !== 'button' || name.length < 15) continue
    const card = cardOf((await browser.field(leave, ref))?.value ?? '')
    if (card) cards.push({ ...card, ref })
  }
  return cards
}
const jobShown = (url: string) =>
  /^\d+$/.exec(new URL(url).searchParams.get('currentJobId') ?? '')?.[0] ?? null

/** Reads the results of one search and gives the jobs that are worth opening. */
export async function searchPlace(
  services: Services,
  input: z.infer<typeof SearchPlaceInput>,
): Promise<z.infer<typeof SearchedPlace>> {
  const { kysely: db, backgroundBrowser: browser } = services
  const { runId, name, geoId, words, limit } = input
  const nothing: z.infer<typeof SearchedPlace> = { seen: [], open: [], problem: null, stop: null }
  const wanted = limit - input.added.length
  if (wanted <= 0) return nothing
  const search = await savedSearch(db)
  const tracked = await known(db)
  const opened = new Set(input.opened)
  const found = new Map<string, z.infer<typeof SearchedPlace>['seen'][number]>()
  const open: z.infer<typeof SearchedPlace>['open'] = []
  const all = (problem: string | null = null) => ({
    ...nothing,
    seen: [...found.values()],
    open,
    problem,
  })
  const result = await unlessStopped(services, async () => {
    const leave = leaveOf(runId)
    for (let page = 0; page < pages; page++) {
      const query = new URLSearchParams({ keywords: words, geoId })
      if (page) query.set('start', String(page * perPage))
      const start = await browser.open(leave, `${linkedInSearch}?${query}`)
      const at = { place: null as string | null, empty: false }
      const cards = await complete(browser, leave, start, async (view) => {
        at.place = searchedPlace(view.text)?.name ?? null
        at.empty = /no matching jobs|no (?:jobs|results) (?:were )?found/i.test(view.text)
        const each = at.place ? await cardsOn(browser, leave, view) : []
        return each.length || (at.place && at.empty) ? each : null
      })
      if (!at.place || !honoured(at.place, name))
        return all(
          at.place
            ? `LinkedIn showed ${at.place} instead of ${name}, so nothing was saved from it.`
            : 'LinkedIn did not show which place it searched, so nothing was saved from it.',
        )
      // A later page can be past the end.
      if (!cards) return all(page ? null : `LinkedIn showed no list of jobs for ${name}.`)
      let last = jobShown((await browser.read(leave)).url)
      for (const { ref, ...card } of cards) {
        const key = sameJob(card)
        if (found.has(key)) continue
        const { title, company, place } = card
        const reason =
          titleReason(title, search) ??
          placeReason(card, name, search) ??
          workplaceReason(card.workplace, search)
        const seen = { title, company, place, tracked: !reason && tracked.names.has(key), reason }
        found.set(key, seen)
        if (reason || seen.tracked) continue
        // Only a click tells a job's number.
        const after = await press(browser, leave, ref)
        let jobId = after && jobShown(after.url)
        if (jobId && jobId === last) jobId = jobShown((await browser.wait(leave)).url)
        last = jobId ?? last
        if (!jobId) seen.reason = 'It could not be opened from the results.'
        else if (tracked.ids.has(jobId)) seen.tracked = true
        else if (!opened.has(jobId)) {
          opened.add(jobId)
          open.push({ jobId, ...card })
          if (open.length >= wanted) return all()
        }
      }
      if (at.empty || cards.length < perPage / 2) break
    }
    return all()
  })
  return 'seen' in result ? result : { ...all(), ...result }
}

const about = 'About the job'
const notRead = 'Its page could not be read in full.'

/**
 * Opens one listing, checks it once more and saves its whole posting to the tracker. A job is kept
 * by its number, so saving it again changes nothing.
 */
export async function saveJob(
  services: Services,
  { runId, name, job }: z.infer<typeof SaveJobInput>,
): Promise<z.infer<typeof SavedJob>> {
  const { kysely: db, backgroundBrowser: browser } = services
  const no = { added: null, tracked: false, reason: null, stop: null }
  const search = await savedSearch(db)
  const result = await unlessStopped(services, async () => {
    const leave = leaveOf(runId)
    const url = `https://www.linkedin.com/jobs/view/${job.jobId}/`
    await browser.open(leave, url)
    // Listings are opened one after the other, each with a moment to load all of its text.
    const listing = await complete(browser, leave, await browser.wait(leave), async (page) => {
      const read = listingOf(page)
      return read && (await browser.section(leave, about)) ? read : null
    })
    if (!listing) return { ...no, reason: notRead }
    const { title, company, place, age } = listing
    // From here on only the listing's own words count, so a wrong click saves no wrong text.
    const workplace = listing.workplace ?? job.workplace
    const reason =
      titleReason(title, search) ??
      placeReason({ place, workplace }, name, search) ??
      workplaceReason(workplace, search)
    if (reason) return { ...no, reason }
    // Another posting of the same job may have been added since the results were read.
    const others = await trackedJobs(db).where('j.jobId', '!=', job.jobId).execute()
    if (others.some((other) => sameJob(other) === sameJob(listing))) return { ...no, tracked: true }
    let text = await browser.section(leave, about)
    if (text?.more && (await press(browser, leave, text.more)))
      text = await browser.section(leave, about)
    if (!text || text.body.length < 300) return { ...no, reason: notRead }
    const { path, batchId } = newIntake('local-operator')
    const { html, body } = text
    const header = [
      company,
      title,
      `${place} · ${age}`,
      ...(workplace ? [workplaceNames[workplace]] : []),
    ].join('\n')
    await receiveIntake(path.split('/').at(-1)!, [{ url, title, header, html, body }])
    await archiveIntake(batchId, undefined, search)
    await importJobs(db)
    return { ...no, added: { jobId: job.jobId, title, company, location: place, workplace } }
  })
  return 'added' in result ? result : { ...no, ...result }
}
