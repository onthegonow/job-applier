// Whether the jobs in the list can still be applied to. It opens a job's own page and looks for the
// posting that was saved, and never looks at a job the person applied to or archived. A page without
// the posting is only held at first: LinkedIn may be down, so `confirmGone` waits for a proof.
import type { Kysely } from 'kysely'
import type { z } from 'zod'
import type { DB } from '#job-db/schema.gen.js'
import { inProgress, interviewing, undecided } from '../job-applier/application-status.js'
import { linkedIn } from '../job-applier/browser-steps.js'
import { readPublicPage } from '../job-applier/company-research.js'
import { linkedInSearch } from '../job-applier/job-search.js'
import { unqueueScores } from '../job-applier/job-scores.js'
import { postingSnapshot } from '../job-applier/requirements.js'
import { submitted } from '../job-applier/submission.js'
import { archiveUnavailable } from '../job-applier/tracker.js'
import { JobState } from '../job-applier/tracker.schemas.js'
import { NeedsPerson, type PageView } from '../services/background-browser.js'
import { complete, leaveOf, unlessStopped, type Services } from './linkedin.js'
import { controlsIn, finishedPlace, listingOf, plain, sameJob } from './listing-text.js'
import type {
  CheckListingInput,
  ConfirmGoneInput,
  GoneConfirmed,
  JobsPageSeen,
  ListingChecked,
  ListingResult,
} from './listing-check.schemas.js'

type Db = Kysely<DB>
type Verdict = { result: z.infer<typeof ListingResult>; evidence: string }

const day = 86_400_000
/**
 * Most postings live two to four weeks. At most ten pages are opened a day: eight postings, and two
 * to tell whether LinkedIn itself works.
 */
const limits = { perDay: 8, chosenDays: 14, untouchedDays: 21, againDays: 7, tries: 2 }

const midnight = (now: number) => new Date(now).setHours(0, 0, 0, 0)

/**
 * One run for each day of this Mac, so a day whose checks were stopped or failed has no second one.
 */
export const checksWork = (now = Date.now()) => {
  const date = new Date(now)
  const today = [date.getFullYear(), date.getMonth() + 1, date.getDate()].join('-')
  return { workflow: 'checkListings', key: `listings:${today}`, again: 'never' as const }
}

/** Jobs that are still to be applied to, each with its age and its last check. */
async function openJobs(db: Db) {
  const rows = await db
    .selectFrom('jobApplierJobs as j')
    .innerJoin('jobApplierApplications as a', 'a.jobId', 'j.jobId')
    .innerJoin('jobApplierCompanies as c', 'c.companyId', 'j.companyId')
    .leftJoin('jobApplierListingChecks as l', 'l.jobId', 'j.jobId')
    .select(['j.jobId', 'j.title', 'j.listingUrl', 'j.detailsJson', 'c.name as company'])
    .select(['a.dataJson', 'l.checkedMs', 'l.result', 'l.tries'])
    .execute()
  return rows.flatMap(({ dataJson, detailsJson, ...row }) => {
    const state = JobState.parse(JSON.parse(dataJson))
    const { status } = state
    const before = status === 'New' || (inProgress(status) && !interviewing.includes(status))
    if (!before || submitted(state) || state.hiddenFromTracker) return []
    const found = Date.parse(String(JSON.parse(detailsJson).entered ?? ''))
    return [{ ...row, found, untouched: undecided(state) }]
  })
}
type OpenJob = Awaited<ReturnType<typeof openJobs>>[number]

function isDue(job: OpenJob, now: number) {
  const { found, untouched, checkedMs, result } = job
  const age = (now - found) / day
  // A job without a date has no age.
  if (!(age > (untouched ? limits.untouchedDays : limits.chosenDays))) return false
  if (checkedMs === null) return true
  if (result === 'unknown') return job.tries! < limits.tries && checkedMs < midnight(now)
  return result === 'open' && !untouched && now - checkedMs >= limits.againDays * day
}

/** What to look at today: the jobs the person chose come first, then the oldest. */
export async function dueListings(db: Db, now = Date.now()) {
  // A run that a restart cut off goes on as another one, and the day's limit stays.
  const { looked } = await db
    .selectFrom('jobApplierListingChecks')
    .select((e) => e.fn.countAll<number>().as('looked'))
    .where('checkedMs', '>=', midnight(now))
    .executeTakeFirstOrThrow()
  const due = (await openJobs(db)).filter((job) => isDue(job, now))
  due.sort((a, b) => Number(a.untouched) - Number(b.untouched) || a.found - b.found)
  return due.slice(0, Math.max(0, limits.perDay - looked)).map(({ jobId }) => jobId)
}

const closedWords =
  /[^\n]*\b(?:no longer accepting applications|(?:job|position|role|posting|vacancy) (?:is|has been) (?:closed|filled)|(?:job|position|role|posting|vacancy) is no longer (?:available|open|active))\b[^\n]*/i
/** Only picks the line to show. Whether the posting is there is decided without any wording. */
const excuse =
  /[^\n]*\b(?:no longer|not found|(?:doesn|isn)[’']t (?:exist|available)|went wrong|error)\b[^\n]*/i
const quote = (text: string) => text.replace(/\s+/g, ' ').trim().slice(0, 160)

export type Original = {
  jobId: string
  title: string
  company: string
  /** The saved posting. Null when there is none. */
  text: string | null
}
const wordsOf = (text: string) => plain(text).match(/[\p{L}\p{N}]+/gu) ?? []
/** Each run of five words. They survive another layout and small edits. */
const runsOf = (words: string[]) => words.slice(4).map((_, i) => words.slice(i, i + 5).join(' '))
/** A posting with fewer runs is too thin to compare by its text. */
const fewest = 50
const half = (runs: string[], shown: Set<string>) =>
  runs.length >= fewest && runs.filter((run) => shown.has(run)).length >= runs.length / 2
/** Half of the posting, or of its beginning: LinkedIn folds the rest of a long one. */
function textThere(text: string, page: string) {
  const runs = runsOf(wordsOf(text))
  const shown = new Set(runsOf(wordsOf(page)))
  return half(runs, shown) || half(runs.slice(0, 2 * fewest), shown)
}

/** Whether a LinkedIn page shows the posting that was saved. */
function isThere(page: Pick<PageView, 'url' | 'title' | 'text'>, job: Original) {
  const listing = listingOf(page)
  const number = /^\/jobs\/view\/(?:.*\D)?(\d+)\/?$/.exec(new URL(page.url).pathname)?.[1]
  if (listing && sameJob(listing) === sameJob(job)) return true
  if (number && number !== job.jobId) return false
  if (job.text && textThere(job.text, page.text)) return true
  if (!number || !listing) return false
  // The app or the employer may have reworded one of the two.
  const thin = runsOf(wordsOf(job.text ?? '')).length < fewest
  return (
    plain(listing.title) === plain(job.title) ||
    (thin && plain(listing.company) === plain(job.company))
  )
}

/** What a LinkedIn page says while the posting is on it, or null while it may still load. */
export function verdictOf(
  page: Pick<PageView, 'url' | 'title' | 'text'>,
  job: Original,
): Verdict | null {
  if (!isThere(page, job)) return null
  // The posting's own words about applications are not LinkedIn's.
  const [head] = page.text.split(/^# About the job$/m)
  const closed = closedWords.exec(head)
  if (closed) return { result: 'closed', evidence: quote(closed[0]) }
  const apply = controlsIn(head).find(({ name }) =>
    /^(?:easy apply|apply|continue applying)\b/i.test(name),
  )
  return apply ? { result: 'open', evidence: quote(apply.name) } : null
}

/** What a page shows in place of the posting, in a few of its own words. */
export function insteadOf(page: Pick<PageView, 'url' | 'title' | 'text'>, jobId: string) {
  const listing = listingOf(page)
  if (listing) return quote(`${listing.title} · ${listing.company}`)
  const title = page.title.replace(/^\(\d+\+?\) /, '')
  // Another page, such as the feed, shows what has nothing to do with the job.
  if (!new URL(page.url).pathname.includes(jobId)) return quote(title) || 'Another page'
  const lines = page.text
    .split('\n')
    .filter((line) => /\p{L}/u.test(line) && !/^(?:\[|#)/.test(line))
  return quote(excuse.exec(lines.join('\n'))?.[0] ?? lines[0] ?? title) || 'An empty page'
}

/** The saved posting, or null for a job that was only found in a list. */
function originalText(jobId: string) {
  try {
    return postingSnapshot(jobId).text
  } catch {
    return null
  }
}

/**
 * Any other site is read without a browser, so a page without the posting may only need one. It is
 * gone when the site says so, or leads to another page that shows something else.
 */
export async function elsewhere(
  url: string,
  job: Original,
  readPage = readPublicPage,
): Promise<Verdict> {
  const { page, missing } = await readPage(url)
  if (missing) return { result: 'gone', evidence: `HTTP ${missing}` }
  const unknown: Verdict = { result: 'unknown', evidence: '' }
  if (!page) return unknown
  const text = plain(page.text)
  if (text.includes(plain(job.title)) || (job.text && textThere(job.text, page.text))) {
    const closed = closedWords.exec(page.text)
    return closed
      ? { result: 'closed', evidence: quote(closed[0]) }
      : { result: 'open', evidence: quote(job.title) }
  }
  const own = new URL(url).pathname.split('/').filter(Boolean).at(-1)
  const moved = own && !new URL(page.url).pathname.split('/').includes(own)
  return moved && text ? { result: 'gone', evidence: quote(page.text) } : unknown
}

/** Looks at a page that shows the posting, before it counts as open without a button to apply. */
const enoughLooks = 5

/** Opens a posting on LinkedIn. Without it on the page the result is `gone`, which is no proof yet. */
async function onLinkedIn(services: Services, runId: string, job: Original) {
  const { backgroundBrowser: browser } = services
  return unlessStopped(services, async (): Promise<Verdict> => {
    const leave = leaveOf(runId)
    const gone = (evidence: string): Verdict => ({ result: 'gone', evidence })
    try {
      await browser.open(leave, `https://www.linkedin.com/jobs/view/${job.jobId}/`)
      let last = await browser.wait(leave)
      let looks = 0
      const verdict = await complete(browser, leave, last, (page): Verdict | null => {
        last = page
        const found = verdictOf(page, job)
        // It is up, and a button to apply would have come by now.
        if (found || ++looks < enoughLooks || !isThere(page, job)) return found
        return { result: 'open', evidence: quote(job.title) }
      })
      return verdict ?? gone(insteadOf(last, job.jobId))
    } catch (error) {
      if (!unreachable(error)) throw error
      return gone(
        error instanceof NeedsPerson ? 'Another website' : 'The address could not be opened',
      )
    }
  })
}
/** The address leads nowhere or off LinkedIn. Without internet it looks the same. */
const unreachable = (error: unknown) =>
  error instanceof NeedsPerson
    ? error.reason === 'tab'
    : error instanceof Error && error.message === 'page'

/** Postings on LinkedIn that were not on their page today and wait for a proof. */
async function heldToday(db: Db, now: number) {
  const rows = await db
    .selectFrom('jobApplierListingChecks')
    .select(['jobId', 'evidence'])
    .where('checkedMs', '>=', midnight(now))
    .where('result', '=', 'unknown')
    .execute()
  const held = new Map(rows.map(({ jobId, evidence }) => [jobId, evidence]))
  // The person may have applied to one or archived it meanwhile.
  return (await openJobs(db)).flatMap((job) => {
    const evidence = held.get(job.jobId)
    return evidence !== undefined && linkedIn(job.listingUrl) ? [{ ...job, evidence }] : []
  })
}

/**
 * Looks at one job's page and keeps what it says. A second look on the same day does nothing, unless
 * it is the one that `confirmGone` asked for.
 */
export async function checkListing(
  services: Services,
  { runId, jobId, again = false }: z.infer<typeof CheckListingInput>,
): Promise<z.infer<typeof ListingChecked>> {
  const { kysely: db } = services
  const now = Date.now()
  const nothing = { result: null, stop: null }
  // The person may have applied or archived it since the day's jobs were chosen.
  const jobs = again ? await heldToday(db, now) : await openJobs(db)
  const job = jobs.find((each) => each.jobId === jobId)
  if (!job || (again ? job.tries! > 0 : !isDue(job, now))) return nothing
  // Noted first, so that no restart opens the page a third time.
  if (again)
    await db
      .updateTable('jobApplierListingChecks')
      .set({ tries: 1 })
      .where('jobId', '=', jobId)
      .execute()
  const original = { ...job, text: originalText(jobId) }
  const onSite = linkedIn(job.listingUrl)
  const read = onSite
    ? await onLinkedIn(services, runId, original)
    : await elsewhere(job.listingUrl, original)
  if ('stop' in read) return { result: null, stop: read.stop }
  const held = onSite && read.result === 'gone'
  const seen: Verdict = held ? { ...read, result: 'unknown' } : read
  const tries = held ? Number(again) : seen.result === 'unknown' ? (job.tries ?? 0) + 1 : 0
  await db.transaction().execute((tx) => saveCheck(tx, job, { ...seen, tries }, now))
  return { result: seen.result, stop: null }
}

/**
 * Postings that were not on their page count as gone once LinkedIn showed another one afterwards, or
 * its own jobs page. `again` is the one to look at once more when there is no such proof.
 */
export async function confirmGone(
  db: Db,
  { works }: z.infer<typeof ConfirmGoneInput>,
): Promise<z.infer<typeof GoneConfirmed>> {
  const now = Date.now()
  const held = await heldToday(db, now)
  const shown = await db
    .selectFrom('jobApplierListingChecks as l')
    .innerJoin('jobApplierJobs as j', 'j.jobId', 'l.jobId')
    .select(['j.listingUrl', 'l.checkedMs'])
    .where('l.checkedMs', '>=', midnight(now))
    .where('l.result', 'in', ['open', 'closed'])
    .execute()
  const proof = Math.max(
    0,
    ...shown.filter((row) => linkedIn(row.listingUrl)).map((row) => row.checkedMs),
  )
  const gone = held.filter((job) => works || job.checkedMs! < proof)
  await db.transaction().execute(async (tx) => {
    for (const { evidence, ...job } of gone)
      await saveCheck(tx, job, { result: 'gone', evidence, tries: 0 }, now)
  })
  const left = held.filter((job) => !gone.includes(job))
  const looked = left.some((job) => job.tries! > 0)
  return { gone: gone.length, again: looked ? null : (left[0]?.jobId ?? null) }
}

/** Whether LinkedIn shows its own page for finding jobs, which the search for jobs knows well. */
export async function seeJobsPage(
  services: Services,
  runId: string,
): Promise<z.infer<typeof JobsPageSeen>> {
  const { backgroundBrowser: browser } = services
  const seen = await unlessStopped(services, async () => {
    const leave = leaveOf(runId)
    try {
      const first = await browser.open(leave, linkedInSearch)
      return { works: !!(await complete(browser, leave, first, ({ text }) => finishedPlace(text))) }
    } catch (error) {
      if (!unreachable(error)) throw error
      return { works: false }
    }
  })
  if ('stop' in seen) return { works: false, stop: seen.stop }
  return { ...seen, stop: seen.works ? null : 'browser' }
}

async function saveCheck(
  tx: Db,
  { jobId, title, company }: OpenJob,
  { result, evidence, tries }: Verdict & { tries: number },
  now: number,
) {
  const row = { checkedMs: now, result, evidence, tries }
  await tx
    .insertInto('jobApplierListingChecks')
    .values({ jobId, ...row })
    .onConflict((conflict) => conflict.column('jobId').doUpdateSet(row))
    .execute()
  if (result !== 'closed' && result !== 'gone') return
  if (!(await archiveUnavailable(tx, jobId))) return
  await unqueueScores(tx, jobId)
  const why =
    result === 'closed'
      ? `Its page says “${evidence}”.`
      : `In place of the posting there was “${evidence}”.`
  // A line among the finished work, which the archive's own list can undo.
  await tx
    .insertInto('jobApplierEvents')
    .values({
      ...{ eventKey: `listing:${jobId}:${now}`, jobId, kind: 'checkListings' },
      summary: `Archived as no longer available: ${title} at ${company}. ${why}`,
      occurredAt: now,
    })
    .execute()
}
