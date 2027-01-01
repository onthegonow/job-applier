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
  OpenedJob,
  OpenJobInput,
  SavedJob,
  SaveJobInput,
  SearchedPlace,
  SearchPlaceInput,
  SearchStop,
} from './job-search-run.schemas.js'
import {
  cardOf,
  controlsIn,
  finishedPlace,
  honoured,
  isClear,
  listingOf,
  placeAmong,
  placesOffered,
  placeReason,
  refusesUs,
  sameJob,
  sameTown,
  searchedPlace,
  titleReason,
  workplaceNames,
  workplaceReason,
  type Card,
} from './listing-text.js'
import { knownPlace, rememberPlace } from './places.js'

export type Services = { kysely: Kysely<DB>; backgroundBrowser: BackgroundBrowser }
/** Result pages that are read for one search. */
const pages = 3
const perPage = 25
/** Looks at a page that is not complete yet, a second or more apart. */
const looks = 8
/** For what appears at once, or not at all. */
const shortLooks = 4
/** Tries of a press whose control LinkedIn replaced meanwhile. */
const turns = 3

export const leaveOf = (runId: string): Leave => ({ tab: runId, goes: linkedIn })
class Refused extends Error {}

/** Does the browser work of one step, or says what the person has to do first. */
export async function unlessStopped<T>(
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

/** The page with all of its text. A long one comes in parts. */
async function whole(browser: BackgroundBrowser, leave: Leave, page: PageView) {
  let { text, next } = page
  for (let part = 1; next !== null && part < 5; part++) {
    const more = await browser.read(leave, next)
    text += more.text
    next = more.next
  }
  return { ...page, text }
}
const pageNow = async (browser: BackgroundBrowser, leave: Leave) =>
  whole(browser, leave, await browser.read(leave))

/** Reads the page until it is complete. Null when it never is. */
export async function complete<T>(
  browser: BackgroundBrowser,
  leave: Leave,
  first: PageView,
  read: (page: PageView) => T | null | Promise<T | null>,
  most = looks,
): Promise<T | null> {
  let page = await whole(browser, leave, first)
  for (let look = 1; look <= most; look++) {
    const found = await read(page)
    if (found !== null) return found
    if (look < most) page = await whole(browser, leave, await browser.wait(leave))
  }
  if (refusesUs(page)) throw new Refused()
  return null
}

/** Clicks what only reads. Null when it is gone or its words say that it does more. */
async function press(browser: BackgroundBrowser, leave: Leave, ref: number) {
  const control = await browser.describe(leave, ref)
  if (!control || !onlyReads(control)) return null
  try {
    return await browser.click(leave, ref, control)
  } catch (error) {
    // LinkedIn can replace a control between the two calls.
    if (!(error instanceof NeedsPerson) && !(await browser.describe(leave, ref))) return null
    throw error
  }
}

const geoIdIn = (url: string | null) =>
  /^\d+$/.exec((url && URL.canParse(url) && new URL(url).searchParams.get('geoId')) || '')?.[0] ??
  null

/** The part of looking up a place that did not work, in words for the person. */
class Unread extends Error {}
const boxIn = (text: string) =>
  controlsIn(text).find(
    ({ role, name }) => /^(?:textbox|combobox|text|search)$/.test(role) && /location/i.test(name),
  )

/** Opens the box for the place, on the page that LinkedIn has finished. */
async function openBox(browser: BackgroundBrowser, leave: Leave) {
  for (let turn = 0; turn < turns; turn++) {
    const button = await complete(browser, leave, await browser.read(leave), ({ text }) =>
      finishedPlace(text),
    )
    if (!button) throw new Unread('its page did not finish loading')
    const { text } = await pageNow(browser, leave)
    const box = boxIn(text)
    if (box) return { box, text }
    const after = await press(browser, leave, button.ref)
    const opened =
      after &&
      (await complete(
        browser,
        leave,
        after,
        (page) => {
          const box = boxIn(page.text)
          return box ? { box, text: page.text } : null
        },
        shortLooks,
      ))
    if (opened) return opened
  }
  throw new Unread('the box for the place did not open')
}

/** Types the place in the emptied box: the one text that this workflow ever types. */
async function typePlace(browser: BackgroundBrowser, leave: Leave, place: string) {
  let part = 'the place that was in the box could not be removed'
  for (let turn = 0; turn < turns; turn++) {
    let { box, text } = await openBox(browser, leave)
    if (box.notes.includes('filled')) {
      const clear = controlsIn(text).find(
        ({ role, name }) => role === 'button' && name === 'Clear location',
      )
      if (clear) await press(browser, leave, clear.ref)
      ;({ box, text } = await openBox(browser, leave))
      if (box.notes.includes('filled')) continue
    }
    part = 'the place could not be typed'
    const typed = await browser.set(leave, box.ref, place)
    if ('field' in typed && typed.field?.value === place) return
  }
  throw new Unread(part)
}

/** The number behind a link among the places searched before, for the place with this name. */
async function recentId(browser: BackgroundBrowser, leave: Leave, text: string, name: string) {
  const link = placesOffered(text).find((each) => each.recent && each.name === name)
  return link ? geoIdIn((await browser.describe(leave, link.ref))?.href ?? null) : null
}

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
  const leave = leaveOf(runId)
  const keep = async (name: string, geoId: string) => {
    await rememberPlace(db, place, name, geoId)
    return { ...none, name, geoId }
  }
  const lookUp = async () => {
    await browser.open(leave, linkedInSearch)
    const { text } = await openBox(browser, leave)
    // Places searched before are not LinkedIn's whole list, so they only settle a clear name.
    const before = placesOffered(text).filter(({ recent }) => recent)
    const clear = placeAmong(
      place,
      before.map(({ name }) => name).filter((name) => isClear(place, name)),
    )
    const known = clear && (await recentId(browser, leave, text, clear))
    if (clear && known) return keep(clear, known)

    await typePlace(browser, leave, place)
    let offered: string[] = []
    const chosen = await complete(browser, leave, await browser.wait(leave), ({ text }) => {
      const now = placesOffered(text).filter(({ recent }) => !recent)
      const names = [...new Set(now.map(({ name }) => name))].filter((name) =>
        sameTown(place, name),
      )
      // The list fills up while it is read, so it counts once it stays the same.
      const settled = names.join('\n') === offered.join('\n')
      offered = names
      const name = settled ? placeAmong(place, names) : null
      return now.find((each) => each.name === name) ?? null
    })
    if (!chosen)
      return {
        ...none,
        problem: offered.length
          ? `LinkedIn offers no single match for “${place}”. It lists ${offered.slice(0, 5).join('; ')}. Write the place with its region and country in your job search.`
          : `LinkedIn listed no place after “${place}” was typed. Check its spelling in your job search.`,
      }
    const { name } = chosen
    const link = geoIdIn((await browser.describe(leave, chosen.ref))?.href ?? null)
    if (link) return keep(name, link)
    // The address can still hold the number of the place before.
    const old = geoIdIn((await browser.read(leave)).url)
    const page = await press(browser, leave, chosen.ref)
    const shown =
      page &&
      (await complete(
        browser,
        leave,
        page,
        ({ url, text }) => {
          const at = finishedPlace(text)
          const id = geoIdIn(url)
          return at && honoured(at.name, name) && id !== old ? id : null
        },
        shortLooks,
      ))
    if (shown) return keep(name, shown)
    // Now it is among the places searched before.
    await browser.open(leave, linkedInSearch)
    const again = await openBox(browser, leave)
    const id = await recentId(browser, leave, again.text, name)
    if (id) return keep(name, id)
    throw new Unread(`“${name}” was chosen, but LinkedIn did not give its number`)
  }
  const result = await unlessStopped(services, async () => {
    try {
      return await lookUp()
    } catch (error) {
      if (!(error instanceof Unread)) throw error
      return {
        ...none,
        problem: `Job Applier could not look up “${place}” on LinkedIn: ${error.message}. Search again later.`,
      }
    }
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
        // LinkedIn first shows a page that it soon replaces, with every card on it.
        const each = finishedPlace(view.text) ? await cardsOn(browser, leave, view) : []
        return each.length || (finishedPlace(view.text) && at.empty) ? each : null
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
        let after = await press(browser, leave, ref)
        for (let turn = 1; !after && turn < turns; turn++) {
          const now = await whole(browser, leave, await browser.wait(leave))
          const same = (await cardsOn(browser, leave, now)).find((each) => sameJob(each) === key)
          after = same ? await press(browser, leave, same.ref) : null
        }
        let jobId = after && jobShown(after.url)
        for (let look = 1; jobId && jobId === last && look < shortLooks; look++)
          jobId = jobShown((await browser.wait(leave)).url)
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

/** Opens one listing, checks it once more and keeps its whole posting for `saveJob`. */
export async function openJob(
  services: Services,
  { runId, name, job }: z.infer<typeof OpenJobInput>,
): Promise<z.infer<typeof OpenedJob>> {
  const { kysely: db, backgroundBrowser: browser } = services
  const no = { found: null, tracked: false, reason: null, stop: null }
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
    for (let turn = 0; text?.more && turn < turns; turn++) {
      if (!(await press(browser, leave, text.more))) await browser.wait(leave)
      text = await browser.section(leave, about)
    }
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
    const found = { jobId: job.jobId, title, company, location: place, workplace }
    return { ...no, found: { ...found, batchId } }
  })
  return 'found' in result ? result : { ...no, ...result }
}

/**
 * Puts an opened listing in the tracker. It uses no browser, so a failure is the app's own. A job is
 * kept by its number, so saving it again changes nothing.
 */
export async function saveJob(
  db: Kysely<DB>,
  { batchId, ...added }: z.infer<typeof SaveJobInput>['found'],
): Promise<z.infer<typeof SavedJob>> {
  await archiveIntake(batchId, undefined, await savedSearch(db))
  await importJobs(db)
  return { added, tracked: false, reason: null, stop: null }
}
