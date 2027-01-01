// Search, triage and the application path: 18 postings of 13 employers, most of them still to be
// reviewed. The shape comes from a tracker in daily use; every name and text is made up.
import type { Kysely } from 'kysely'
import type { z } from 'zod'
import type { JobState } from '../../../../src/job-applier/tracker.schemas.js'
import { companyIdFor } from '../../../../src/job-applier/companies.js'
import type { DB } from '#job-db/schema.gen.js'

export const day = 86_400_000
/** Every date in the fixtures counts from here, so they never depend on the clock. */
export const start = Date.UTC(2026, 0, 5, 9)

/** What the tracker keeps of one application, as it starts. */
export const applicationState = (change: Record<string, unknown> = {}) => ({
  completed: [] as z.infer<typeof JobState>['completed'],
  status: 'In review',
  applied: '',
  selected: false,
  notes: '',
  lead: '',
  profile: '',
  message: '',
  requests: [],
  lastAction: '',
  ...change,
})
export const addApplication = (
  db: Kysely<DB>,
  jobId: string,
  change: Record<string, unknown> = {},
  version = 1,
) =>
  db
    .insertInto('jobApplierApplications')
    .values({ jobId, version, dataJson: JSON.stringify(applicationState(change)) })
    .execute()

const long = 'Compared with the main résumé: planning and pricing match, team size is not stated. '
/** Named by the case each stands for, so a test can say which one it needs. */
export const jobIds = {
  applied: '9000000001',
  interview: '20260105000002',
  closed: '9000000003',
  /** Its mail came before anybody tracked it. */
  untracked: '9000000004',
  /** Two postings of one role by one employer. */
  duplicate: ['9000000005', '9000000006'],
  noScore: '9000000007',
  noRegion: '9000000008',
  longTitle: '9000000009',
  notEnglish: ['9000000010', '9000000011'],
  outreach: '9000000001',
} as const

type Job = {
  id: string
  company: string
  title: string
  location: string
  region: '' | 'EU' | 'US'
  score?: number
  pay?: string
  state?: Record<string, unknown>
}
const same = 'Senior Product Manager, Workshop Tools'
export const jobs: Job[] = [
  {
    ...{ id: jobIds.applied, company: 'Zorblatt Tools', title: 'Head of Product', score: 75 },
    ...{ location: 'Berlin, Germany', region: 'EU', pay: '€90,000 – €120,000 a year' },
    state: {
      ...{ status: 'Applied', applied: '2026-01-06', submittedAt: '2026-01-06T10:00:00.000Z' },
      ...{ completed: ['resume', 'form', 'letter', 'outreach'], notes: long.repeat(13) },
      lastAction: 'Submitted by the person',
    },
  },
  {
    ...{ id: jobIds.interview, company: 'Quillfeather', title: 'Product Lead', region: '' },
    location: 'Remote',
    // The person set this after the mail that scheduled the interview.
    state: {
      ...{ status: 'Interview Complete', statusSetAt: start + 4 * day, lead: 'Robin Sample' },
      baseline: { status: 'Interview Complete', at: start + 4 * day },
    },
  },
  {
    ...{
      id: jobIds.closed,
      company: 'Plumbus Works',
      title: 'Product Manager | Remote',
      score: 37,
    },
    ...{ location: 'United States', region: 'US', state: { status: 'Closed' } },
  },
  {
    ...{ id: jobIds.untracked, company: 'Mossbank Labs', title: 'Principal PM – Data' },
    ...{ location: 'London', region: '', score: 57 },
    state: { status: 'Untracked', hiddenFromTracker: true },
  },
  ...jobIds.duplicate.map((id): Job => {
    const place = { location: 'Hamburg, Germany', region: 'EU', score: 66 } as const
    return { id, company: 'Zorblatt Tools', title: same, ...place }
  }),
  {
    ...{ id: jobIds.noScore, company: 'Tern & Tide', title: 'Group Product Manager' },
    ...{ location: 'New York, NY', region: 'US', pay: '$180,000 – $210,000 a year' },
  },
  {
    ...{ id: jobIds.noRegion, company: 'Quillfeather', title: 'Product Owner - Billing' },
    ...{ location: 'EMEA (Remote)', region: '', score: 46 },
  },
  {
    ...{ id: jobIds.longTitle, company: 'Lanternfish', region: 'US', score: 70 },
    title: 'Director of Product Management, Scheduling and Dispatch Platform (Remote) | US',
    ...{ location: 'San Francisco Bay Area', pay: '$200K/yr - $240K/yr plus equity and bonus' },
  },
  {
    ...{
      id: jobIds.notEnglish[0],
      company: 'Käferwerk',
      title: 'Produktmanager für Lagersoftware',
    },
    ...{ location: 'München', region: 'EU', score: 55 },
  },
  {
    ...{ id: jobIds.notEnglish[1], company: 'Atelier Brume', title: 'Chef de produit – Réseau' },
    ...{ location: 'Paris, Île-de-France', region: 'EU', score: 39 },
  },
  ...['Birchline', 'Copperkettle', 'Driftwood Health', 'Emberline', 'Zorblatt Tools', 'Birchline']
    .concat('Fernhollow')
    .map((company, i): Job => {
      const place = i % 2 ? ({ region: 'US', location: 'Austin, TX' } as const) : undefined
      const pay = i < 3 ? '$150,000 – $170,000' : undefined
      const title = ['Product Manager', 'Senior PM', 'Product Lead - Growth'][i % 3] + ' ' + (i + 1)
      const id = String(9000000012 + i)
      return { id, company, title, region: 'EU', location: 'Berlin', score: 66 + i, pay, ...place }
    }),
]

export async function seedApplications(db: Kysely<DB>) {
  const employers = [...new Set(jobs.map(({ company }) => company))]
  await db
    .insertInto('jobApplierCompanies')
    .values(
      employers.map((name, i) => ({
        companyId: companyIdFor(name),
        name,
        website: `https://employer-${i + 1}.example`,
        industry: i % 2 ? 'Software Development' : 'Logistics and Supply Chain Technology',
        // One employer was never found, and two of three have no headcount.
        product: i ? 'Synthetic planning software for small workshops. '.repeat(3) : null,
        summary: i ? 'Synthetic summary of an employer that does not exist. '.repeat(2) : null,
        employees: i % 3 ? null : '201-500 employees',
        employeesUrl: i % 3 ? null : `https://employer-${i + 1}.example/about`,
        researchedAt: i ? new Date(start).toISOString() : null,
      })),
    )
    .execute()
  await db
    .insertInto('jobApplierJobs')
    .values(
      jobs.map((job, i) => ({
        jobId: job.id,
        companyId: companyIdFor(job.company),
        title: job.title,
        listingUrl:
          job.id === jobIds.interview
            ? 'https://agency.example/roles/product-lead'
            : `https://www.linkedin.com/jobs/view/${job.id}/`,
        source: job.id === jobIds.interview ? 'Recruiter' : 'LinkedIn',
        location: job.location,
        archivePath: job.id === jobIds.interview ? null : `archive/${job.id}/0001-synthetic.html`,
        // Read already for who hires, so the app does not ask at launch.
        postedForSource: `archive/${job.id}/0001-synthetic.html`,
        ageAtCapture: job.id === jobIds.interview ? null : `${i + 1} days ago`,
        compensation: job.pay ?? null,
        score: job.score ?? null,
        region: job.region,
        archived: i % 5 === 1 ? 0 : 1,
        captureHash: String(i).padStart(64, '0'),
        detailsJson: JSON.stringify({
          ...{ direct: '', fit: job.score ? 'B' : '', industry: 'Software', workplace: 'Hybrid' },
          ...{ match: long, check: 'Is the team size stated?', entered: '2026-01-05' },
          ...{ seen: '2026-01-05', lastResponse: '', response: '', mutuals: '' },
          locationFit: job.region === 'US' ? 'Good' : '',
        }),
      })),
    )
    .execute()
  for (const [i, { id, state }] of jobs.entries()) {
    const notes = i % 9 === 8 ? '' : long.repeat(1 + (i % 4))
    await addApplication(
      db,
      id,
      { baseline: { status: state?.status ?? 'In review' }, notes, ...state },
      i % 8,
    )
  }
}
