import type { Kysely } from 'kysely'
import type { z } from 'zod'
import type { DB } from '#job-db/schema.gen.js'
import { ConflictError } from '#pikku/error'
import { normalizedName } from './companies.js'
import { linkPosting } from './download.js'
import { jobRegion } from './drafts.js'
import { readJobSearch } from './onboarding.js'
import { escape, jobIdFor, jobIdFrom, savePostings } from './scout.js'
import type { AddJobInput, AddJobOutput } from './scout.schemas.js'
import {
  archivePath,
  jobApplierPaths,
  latestVersion,
  loadCatalog,
  loadJob,
  lockedApplication,
  type JobRecord,
} from './storage.js'
import { assertOpen } from './submission.js'
import { trackedJob } from './tracked-jobs.js'
import { importJobs } from './tracker.js'

type Details = Omit<z.infer<typeof AddJobInput>, 'location'> & { location: string }

const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim()
// oxlint-disable-next-line no-control-regex
const printable = (text: string) => text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '')

/** The person's text as the simple page that a saved posting is, with its lists as lists. */
function markup(text: string) {
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const item = /^[-*•–]\s+(.+)$/.exec(line)
      return { list: !!item, text: item ? item[1] : line }
    })
  const html = lines.map(({ list, text: line }, i) => {
    if (!list) return `<p>${escape(line)}</p>`
    const [first, last] = [!lines[i - 1]?.list, !lines[i + 1]?.list]
    return `${first ? '<ul>' : ''}<li>${escape(line)}</li>${last ? '</ul>' : ''}`
  })
  return { html: html.join('\n'), body: lines.map((line) => line.text).join('\n') }
}

/** The job these details are of: the one at this address, or one described the same way before. */
function idFor({ title, company, location, url }: Details, catalog: Record<string, JobRecord>) {
  const linked = url && jobIdFor(url)
  if (linked && catalog[linked]) return linked
  const same = (a: string, b: string) => normalizedName(a) === normalizedName(b)
  const before = Object.entries(catalog).find(
    ([, job]) =>
      job.told &&
      same(job.title, title) &&
      same(job.company, company) &&
      (!location || !job.location || same(job.location, location)) &&
      (!url || !job.url),
  )
  const identity = ['told', ...[company, title, location].map(normalizedName)]
  return before?.[0] ?? (linked || jobIdFrom(JSON.stringify(identity)))
}

/**
 * Adds a job the person described to the tracker, with its posting where a page saved from the
 * browser goes. The same details always lead to the same job. A page saved from the site is
 * never replaced by a description.
 */
export async function addJob(
  db: Kysely<DB>,
  input: z.infer<typeof AddJobInput>,
  paths = jobApplierPaths(),
): Promise<z.infer<typeof AddJobOutput>> {
  const details = {
    url: input.url,
    posting: printable(input.posting),
    title: oneLine(printable(input.title)),
    company: oneLine(printable(input.company)),
    location: oneLine(printable(input.location ?? '')),
  }
  const { title, company, location, url = '' } = details
  const { coverLetter } = input
  const search = await readJobSearch(db)
  return lockedApplication(paths.opportunities, async () => {
    const catalog = loadCatalog(paths)
    const jobId = idFor(details, catalog)
    const tracked = await trackedJob(db, jobId)
    if (
      tracked &&
      (normalizedName(tracked.title) !== normalizedName(title) ||
        normalizedName(tracked.company) !== normalizedName(company))
    )
      throw new ConflictError(
        `This link is tracked as ${tracked.title} at ${tracked.company}. Give that title and company, or another link.`,
      )
    const before = catalog[jobId]?.versions.at(-1)?.path
    if (!before || catalog[jobId].told) {
      await assertOpen(db, jobId)
      const header = [company, title, location].filter(Boolean).join('\n')
      const more = { told: true, ...markup(details.posting) }
      const posting = { url, title, header, location, coverLetter, ...more }
      savePostings(new Map([[jobId, posting]]), {}, paths, new Date(), undefined, search)
    }
    const job = loadJob(jobId, paths)
    archivePath(jobId, job, paths)
    await importJobs(db, paths)
    const { path } = latestVersion(job)
    // A row from the person's own sheet keeps its cells, which know no saved posting.
    await linkPosting(db, jobId, path, job)
    return {
      jobId,
      created: !tracked,
      posting: path === before ? ('kept' as const) : ('saved' as const),
      coverLetter: !!job.coverLetter,
      region: jobRegion(jobId, job, paths) || null,
    }
  })
}
