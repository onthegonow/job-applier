import type { Kysely, Selectable } from 'kysely'
import type { DB, JobApplierCompanies } from '#job-db/schema.gen.js'
import { NotFoundError } from '#pikku/error'
import type { z } from 'zod'
import { join } from 'node:path'
import { recordOutcomes } from '../learning/outcomes.js'
import { digest, jobApplierPaths, loadCatalog, readJson } from './storage.js'
import { JobState, type TrackerRow } from './tracker.schemas.js'
import { markSubmitted, startBaseline, undecided } from './application-status.js'
import { applyMail } from '../mail/mail-store.js'
import {
  CompanySources,
  type CompanyLookup,
  type CompanyReading,
  type ResearchTicket,
  CompanyProfile,
} from './company.schemas.js'

type Db = Kysely<DB>
type Row = z.infer<typeof TrackerRow>
type Ticket = z.infer<typeof ResearchTicket>
type Company = Selectable<JobApplierCompanies>
export const normalizedName = (name: string) =>
  name.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase()
export const companyIdFor = (name: string) => digest(normalizedName(name))
export function companySources(name: string, paths = jobApplierPaths()) {
  const sites = readJson<Record<string, unknown>>(join(paths.local, 'company-sites.json'), {})
  const supplied = Object.values(loadCatalog(paths)).find(
    (j) => j.review?.companySources && companyIdFor(j.company) === companyIdFor(name),
  )
  return CompanySources.safeParse(supplied?.review?.companySources ?? sites[normalizedName(name)])
    .data
}
/** Where to read about it. Sources are kept by an employer's name, which a clinic can share. */
export function siteOfCompany({
  companyId,
  name,
  website,
}: Pick<Company, 'companyId' | 'name' | 'website'>) {
  const sources = companyId === companyIdFor(name) ? companySources(name) : undefined
  return sources ?? (website ? { website } : undefined)
}
export const lookupOf = ({
  researchedAt,
  researchKey,
  researchDue,
}: Pick<Company, 'researchedAt' | 'researchKey' | 'researchDue'>): CompanyLookup =>
  researchedAt ? 'done' : researchDue !== null ? 'pending' : researchKey ? 'failed' : 'none'

export type ImportedJob = Omit<
  Row,
  'application' | 'standing' | 'pages' | 'cover' | 'done' | 'total' | 'version' | 'companyInfo'
> & {
  captureHash: string
  /** Its review said so before it was listed. */
  outOfScope?: boolean
}
async function linkJob(tx: Db, row: ImportedJob, paths = jobApplierPaths()) {
  const { companyId, company: name } = row
  const site = companySources(name, paths)
  const website = site?.website ?? null
  const industry =
    row.cells[6]
      ?.split(',')
      .map((t) => t.trim())
      .filter((t) => t && !/^(series |seed|pre-seed|startup)/i.test(t))
      .join(', ') || null
  await tx
    .insertInto('jobApplierCompanies')
    .values({
      companyId,
      name,
      website,
      industry,
      product: null,
      summary: null,
      financing: null,
      financingUrl: null,
      employees: null,
      employeesUrl: null,
      researchedAt: null,
      researchKey: null,
      researchDue: null,
    })
    .onConflict((c) =>
      c.column('companyId').doUpdateSet((eb) => ({
        website: eb.fn.coalesce('excluded.website', 'jobApplierCompanies.website'),
        industry: eb.fn.coalesce('jobApplierCompanies.industry', 'excluded.industry'),
      })),
    )
    .execute()
  const cells = row.cells
  const job = {
    captureHash: row.captureHash,
    region: row.region,
    archived: Number(row.downloaded),
    score: row.score,
    detailsJson: JSON.stringify({
      direct: cells[4],
      fit: cells[5],
      industry: cells[6],
      workplace: cells[8],
      match: cells[10],
      check: cells[11],
      entered: cells[13],
      seen: cells[14],
      lastResponse: cells[20],
      response: cells[21],
      mutuals: cells[22],
      locationFit: cells[23],
    }),
    companyId,
    title: row.title,
    listingUrl: row.url,
    source: row.source,
    location: row.location,
    ageAtCapture: row.ageAtCapture,
    compensation: row.compensation,
    archivePath: row.cells[16] || null,
  }
  await tx
    .insertInto('jobApplierJobs')
    .values({ jobId: row.id, ...job })
    .onConflict((c) => c.column('jobId').doUpdateSet(job))
    .execute()
}
export async function queueCompany(
  tx: Db,
  row: Pick<Row, 'id' | 'companyId' | 'version' | 'applied'>,
): Promise<Ticket> {
  const idempotencyKey = digest(JSON.stringify([row.companyId, row.id, row.version, row.applied]))
  return queue(tx, { companyId: row.companyId, idempotencyKey })
}
async function queue(tx: Db, ticket: Ticket) {
  await tx
    .updateTable('jobApplierCompanies')
    .set({ researchKey: ticket.idempotencyKey, researchDue: Date.now() + 300000 })
    .where('companyId', '=', ticket.companyId)
    .execute()
  return ticket
}
/** The one lookup of a company that the app starts by itself. Nothing when there was one before. */
export async function askOnce(db: Db, companyId: string) {
  await db.transaction().execute(async (tx) => {
    const company = await tx
      .selectFrom('jobApplierCompanies')
      .select('companyId')
      .where('companyId', '=', companyId)
      .where('researchKey', 'is', null)
      .executeTakeFirst()
    if (company)
      await queue(tx, {
        companyId,
        idempotencyKey: digest(JSON.stringify([companyId, 'scoring'])),
      })
  })
}
/** The lookup that the person asks for, or null when its facts are there. One under way is kept. */
export async function askForResearch(
  db: Db,
  companyId: string,
  again = false,
): Promise<Ticket | null> {
  return db.transaction().execute(async (tx) => {
    const company = await tx
      .selectFrom('jobApplierCompanies')
      .selectAll()
      .where('companyId', '=', companyId)
      .executeTakeFirstOrThrow(() => new NotFoundError('This company is not in the tracker.'))
    const { researchKey, researchDue } = company
    if (researchDue !== null && researchKey)
      return { companyId, idempotencyKey: researchKey, asked: true }
    if (lookupOf(company) === 'done' && !again) return null
    // It follows from the last one, so two presses at once ask for the same lookup.
    const idempotencyKey = digest(JSON.stringify([companyId, 'asked', researchKey]))
    return queue(tx, { companyId, idempotencyKey, asked: true })
  })
}
export async function readProfile(db: Db, companyId: string) {
  const row = await db
    .selectFrom('jobApplierCompanies')
    .selectAll()
    .where('companyId', '=', companyId)
    .executeTakeFirst()
  if (!row) return null
  return CompanyProfile.parse({
    ...Object.fromEntries(Object.entries(row).filter(([, v]) => v !== null)),
    lookup: lookupOf(row),
    pending: row.researchDue !== null,
  })
}

// The catalog and confirmed receipt files survive a crash before the first workflow starts.
export async function indexRecords(db: Db, rows: ImportedJob[], paths = jobApplierPaths()) {
  const confirmed: Parameters<typeof recordOutcomes>[1][] = []
  const tickets = await db.transaction().execute(async (tx) => {
    const pending: Ticket[] = []
    const records = await tx.selectFrom('jobApplierApplications').selectAll().execute()
    const catalog = await tx.selectFrom('jobApplierJobs').select(['jobId', 'captureHash']).execute()
    const hashes = new Map(catalog.map((job) => [job.jobId, job.captureHash]))
    for (const row of rows) {
      const old = records.find((r) => r.jobId === row.id)
      if (hashes.get(row.id) !== row.captureHash) await linkJob(tx, row, paths)
      const prior = old ? JobState.parse(JSON.parse(old.dataJson)) : undefined
      const receipt = readJson<{ submitted?: { confirmed?: string } }>(
        join(paths.local, 'applications', row.id, 'target.json'),
        {},
      ).submitted?.confirmed
      const newlyConfirmed = !!receipt && !prior?.applied
      if (!old || newlyConfirmed) {
        const version = (old?.version ?? 0) + (newlyConfirmed ? 1 : 0)
        const state = prior ?? JobState.parse(row)
        if (!old) startBaseline(state, Date.now())
        if (newlyConfirmed && receipt) {
          confirmed.push({ ...state, id: row.id, region: row.region })
          state.applied = receipt.slice(0, 10)
          markSubmitted(state)
        }
        if (!old && row.outOfScope && undecided(state)) state.hiddenFromTracker = true
        const dataJson = JSON.stringify(state)
        await tx
          .insertInto('jobApplierApplications')
          .values({ jobId: row.id, version, dataJson })
          .onConflict((c) => c.column('jobId').doUpdateSet({ version, dataJson }))
          .execute()
        if (newlyConfirmed) {
          const replayed = await applyMail(tx, row.id, { keepWithoutMail: true })
          const saved = { ...row, version: replayed?.version ?? version, applied: state.applied }
          pending.push(await queueCompany(tx, saved))
        }
      }
    }
    const due = await tx
      .selectFrom('jobApplierCompanies')
      .select(['companyId', 'researchKey'])
      .where('researchDue', '<=', Date.now())
      .execute()
    for (const row of due) {
      if (!row.researchKey) continue
      await tx
        .updateTable('jobApplierCompanies')
        .set({ researchDue: Date.now() + 900000 })
        .where('companyId', '=', row.companyId)
        .execute()
      pending.push({ companyId: row.companyId, idempotencyKey: row.researchKey })
    }
    return { pending }
  })
  for (const state of confirmed)
    await recordOutcomes(db, state, { ...state, status: 'Applied' }, paths)
  return tickets
}
export async function saveResearch(db: Db, input: z.infer<typeof CompanyReading>) {
  const { companyId, idempotencyKey, facts, available } = input
  const updated = await db
    .updateTable('jobApplierCompanies')
    .set({
      ...(facts.name && companyIdFor(facts.name) === companyId && { name: facts.name }),
      ...(facts.industry && { industry: facts.industry }),
      // An overview that the website no longer bears out goes, once it says what the company does.
      ...((facts.summary || facts.product) && { summary: facts.summary ?? null }),
      ...(facts.product && { product: facts.product }),
      ...(facts.financing &&
        facts.financingUrl && { financing: facts.financing, financingUrl: facts.financingUrl }),
      ...(facts.employees &&
        facts.employeesUrl && { employees: facts.employees, employeesUrl: facts.employeesUrl }),
      ...(available && { researchedAt: new Date().toISOString() }),
      researchDue: null,
    })
    .where('companyId', '=', companyId)
    .where('researchKey', '=', idempotencyKey)
    .where('researchDue', 'is not', null)
    .executeTakeFirst()
  return { saved: updated.numUpdatedRows > 0n }
}
