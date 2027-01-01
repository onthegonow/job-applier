import type { Kysely, Selectable } from 'kysely'
import type { DB, JobApplierCompanies } from '#job-db/schema.gen.js'
import { postedForOf } from '../employers/posted-for.js'
import { askOnce, siteOfCompany } from '../job-applier/companies.js'
import { readSearchPrioritiesState, readStandings } from '../job-applier/search-priorities.js'
import type { SingletonServices } from '#pikku/function'
import type { Staying } from './staying.schemas.js'

type Db = Kysely<DB>
type Company = Selectable<JobApplierCompanies>

/** What the app has read about an employer. Undefined when that is nothing. */
export function employerFacts({
  industry,
  product,
  summary,
  financing,
  employees,
}: Pick<Company, 'industry' | 'product' | 'summary' | 'financing' | 'employees'>) {
  const facts = Object.entries({ industry, product, summary, financing, employees })
  // The industry alone comes from the posting itself.
  return facts.some(([name, value]) => value && name !== 'industry')
    ? Object.fromEntries(facts.filter(([, value]) => value))
    : undefined
}

const plain = (text: string) =>
  text
    .normalize('NFKC')
    .replace(/[‘’]/g, "'")
    .replace(/[“”„]/g, '"')
    .replace(/[‐‑–—]/g, '-')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()
/** Whether a text says this, word for word. */
export const saidIn = (source: string, quote: string) =>
  plain(quote).length > 1 && plain(source).includes(plain(quote))

/** Only the facts that their source really states, each once. */
export function statedFacts(
  staying: Staying,
  sources: { posting: string; employer: string },
): Staying {
  const facts = staying.facts.filter(
    ({ quote, from }, i) =>
      saidIn(sources[from], quote) &&
      staying.facts.findIndex((each) => plain(each.quote) === plain(quote)) === i,
  )
  return facts.length ? { ...staying, facts } : { facts, role: null, business: null }
}

const perDay = 10
const perTrack = 5
/**
 * Has the websites of a few employers read, of starred jobs and of those at the top of each track,
 * for a person to whom staying power counts. Every employer is read once, and no assistant is asked.
 */
export async function queueEmployers(
  db: Db,
  runs: Pick<NonNullable<SingletonServices['workflowRunService']>, 'listRuns'> | undefined,
) {
  const { weights } = await readSearchPrioritiesState(db)
  if (!weights?.stayingPower || !runs) return
  const today = await runs.listRuns({ workflowName: 'researchCompany', limit: 50 })
  const since = Date.now() - 86_400_000
  // Those that wait for their run count too, so a repeated step adds none.
  const { waiting } = await db
    .selectFrom('jobApplierCompanies')
    .select(({ fn }) => fn.countAll<number>().as('waiting'))
    .where('researchDue', 'is not', null)
    .executeTakeFirstOrThrow()
  const started = today.filter(({ createdAt }) => new Date(createdAt).getTime() > since).length
  const room = perDay - started - waiting
  if (room <= 0) return
  const [standings, rows] = await Promise.all([
    readStandings(db),
    db
      .selectFrom('jobApplierCompanies as c')
      .innerJoin('jobApplierJobs as j', 'j.companyId', 'c.companyId')
      .innerJoin('jobApplierApplications as a', 'a.jobId', 'j.jobId')
      .selectAll('c')
      .select(['j.jobId', 'a.dataJson', 'j.postedForJson', 'j.postedForChoiceJson'])
      .where('c.researchKey', 'is', null)
      .execute(),
  ])
  const wanted = rows
    // One that only posted the job says nothing about how long it lasts.
    .filter((row) => !postedForOf(row))
    .map((row) => ({
      ...row,
      place: standings.get(row.jobId)?.standing.place ?? null,
      starred: !!JSON.parse(row.dataJson).selected,
    }))
    .filter(({ place, starred }) => place !== null && (starred || place <= perTrack))
    .filter((row) => siteOfCompany(row))
    .sort((a, b) => Number(b.starred) - Number(a.starred) || a.place! - b.place!)
  const companies = [...new Set(wanted.map(({ companyId }) => companyId))].slice(0, room)
  for (const companyId of companies) await askOnce(db, companyId)
}
