// Whether the jobs in the list can still be applied to. It opens a job's own page and reads it, and
// never looks at a job the person applied to or archived.
import type { Kysely } from 'kysely'
import type { z } from 'zod'
import type { DB } from '#job-db/schema.gen.js'
import { inProgress, interviewing, undecided } from '../job-applier/application-status.js'
import { linkedIn } from '../job-applier/browser-steps.js'
import { readPublicPage } from '../job-applier/company-research.js'
import { unqueueScores } from '../job-applier/job-scores.js'
import { submitted } from '../job-applier/submission.js'
import { archiveUnavailable } from '../job-applier/tracker.js'
import { JobState } from '../job-applier/tracker.schemas.js'
import type { PageView } from '../services/background-browser.js'
import { complete, leaveOf, unlessStopped, type Services } from './linkedin.js'
import { controlsIn, listingOf, sameJob } from './listing-text.js'
import type { ListingChecked, ListingResult } from './listing-check.schemas.js'

type Db = Kysely<DB>
type Verdict = { result: z.infer<typeof ListingResult>; evidence: string }

const day = 86_400_000
/** Most postings live two to four weeks. */
const limits = { perDay: 10, chosenDays: 14, untouchedDays: 21, againDays: 7, tries: 2 }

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
  /[^\n]*\b(?:no longer accepting applications|(?:job|position|role|posting|vacancy) (?:is|has been) (?:closed|filled)|(?:job|position|role|posting|vacancy) is no longer (?:available|open))\b[^\n]*/i
const noPage =
  /[^\n]*\b(?:page (?:was )?not found|page (?:doesn[’']t|does not) exist|job (?:posting )?(?:is )?no longer available|job (?:was )?not found)\b[^\n]*/i
const quote = (text: string) => text.replace(/\s+/g, ' ').trim().slice(0, 160)

/** What a LinkedIn page says about the job, or null while it says nothing for sure. */
export function verdictOf(
  page: Pick<PageView, 'url' | 'title' | 'text'>,
  job: { jobId: string; title: string; company: string },
): Verdict | null {
  const [head] = page.text.split(/^# About the job$/m)
  const listing = listingOf(page)
  const own = new URL(page.url).pathname.split(/\D+/).includes(job.jobId)
  if (!listing) {
    const missing = noPage.exec(head.slice(0, 1500))
    return missing && { result: 'gone', evidence: quote(missing[0]) }
  }
  // An employer may reword the title, but the number stays.
  if (!own && sameJob(listing) !== sameJob(job))
    return { result: 'gone', evidence: quote(`${listing.title} · ${listing.company}`) }
  const closed = closedWords.exec(head)
  if (closed) return { result: 'closed', evidence: quote(closed[0]) }
  const apply = controlsIn(head).find(({ name }) =>
    /^(?:easy apply|apply|continue applying)\b/i.test(name),
  )
  return apply ? { result: 'open', evidence: quote(apply.name) } : null
}

const unknown: Verdict = { result: 'unknown', evidence: '' }

/** Any other site is read without a browser. Only what it says plainly counts. */
export async function elsewhere(
  url: string,
  title: string,
  readPage = readPublicPage,
): Promise<Verdict> {
  const { page, missing } = await readPage(url)
  if (missing) return { result: 'gone', evidence: `HTTP ${missing}` }
  if (!page?.text.toLowerCase().includes(title.toLowerCase())) return unknown
  const closed = closedWords.exec(page.text)
  return closed ? { result: 'closed', evidence: quote(closed[0]) } : unknown
}

/** Looks at one job's page and keeps what it says. A second look on the same day does nothing. */
export async function checkListing(
  services: Services,
  { runId, jobId }: { runId: string; jobId: string },
): Promise<z.infer<typeof ListingChecked>> {
  const { kysely: db, backgroundBrowser: browser } = services
  const now = Date.now()
  // The person may have applied or archived it since the day's jobs were chosen.
  const job = (await openJobs(db)).find((each) => each.jobId === jobId)
  if (!job || !isDue(job, now)) return { result: null, stop: null }
  const read = linkedIn(job.listingUrl)
    ? await unlessStopped(services, async () => {
        const leave = leaveOf(runId)
        await browser.open(leave, `https://www.linkedin.com/jobs/view/${jobId}/`)
        const first = await browser.wait(leave)
        return (await complete(browser, leave, first, (page) => verdictOf(page, job))) ?? unknown
      })
    : await elsewhere(job.listingUrl, job.title)
  if ('stop' in read) return { result: null, stop: read.stop }
  await saveCheck(db, job, read, now)
  return { result: read.result, stop: null }
}

async function saveCheck(
  db: Db,
  { jobId, title, company }: OpenJob,
  { result, evidence }: Verdict,
  now: number,
) {
  await db.transaction().execute(async (tx) => {
    const row = { checkedMs: now, result, evidence }
    await tx
      .insertInto('jobApplierListingChecks')
      .values({ jobId, ...row, tries: result === 'unknown' ? 1 : 0 })
      .onConflict((conflict) =>
        conflict.column('jobId').doUpdateSet((eb) => ({
          ...row,
          tries: result === 'unknown' ? eb('jobApplierListingChecks.tries', '+', 1) : 0,
        })),
      )
      .execute()
    if (result !== 'closed' && result !== 'gone') return
    if (!(await archiveUnavailable(tx, jobId))) return
    await unqueueScores(tx, jobId)
    // A line among the finished work, which the archive's own list can undo.
    await tx
      .insertInto('jobApplierEvents')
      .values({
        ...{ eventKey: `listing:${jobId}:${now}`, jobId, kind: 'checkListings' },
        summary: `Archived as no longer available: ${title} at ${company}. Its page says “${evidence}”.`,
        occurredAt: now,
      })
      .execute()
  })
}
