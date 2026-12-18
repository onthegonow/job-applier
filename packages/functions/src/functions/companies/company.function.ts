import { pikkuSessionlessFunc, pikkuVoidFunc } from '#pikku/function'
import {
  CompanyInput,
  CompanyProfile,
  CompanyReading,
  CompanyResult,
  IndexInput,
  IndexResult,
  ResearchTicket,
} from '../../job-applier/company.schemas.js'
import { companySources, readProfile, saveResearch } from '../../job-applier/companies.js'
import { researchWebsite } from '../../job-applier/company-research.js'
import { importJobs } from '../../job-applier/tracker.js'
import {
  loadCatalog,
  digest,
  jobApplierPaths,
  applicationFolder,
  readJson,
} from '../../job-applier/storage.js'
import { join } from 'node:path'

export const OptionalProfile = CompanyProfile.nullable()
export const readCompanyProfile = pikkuSessionlessFunc({
  description: 'Load one shared employer profile from the local database.',
  auth: false,
  readonly: true,
  input: CompanyInput,
  output: OptionalProfile,
  func: async ({ kysely }, { companyId }) => readProfile(kysely, companyId),
})
export const indexApplicationRecords = pikkuSessionlessFunc({
  description:
    'Link archived jobs to employers, reconcile receipts and return unprocessed submissions.',
  input: IndexInput,
  output: IndexResult,
  func: async ({ kysely }) => importJobs(kysely),
})
export const readCompanyWebsite = pikkuSessionlessFunc({
  description: 'Read public employer pages and extract facts with financing and workforce sources.',
  input: ResearchTicket,
  output: CompanyReading,
  func: async ({ kysely }, ticket) => {
    const company = await kysely
      .selectFrom('jobApplierCompanies')
      .select(['name', 'website'])
      .where('companyId', '=', ticket.companyId)
      .where('researchKey', '=', ticket.idempotencyKey)
      .where('researchDue', 'is not', null)
      .executeTakeFirst()
    const site =
      company &&
      (companySources(company.name) ?? (company.website ? { website: company.website } : undefined))
    if (!company || !site) return { ...ticket, facts: {}, available: false }
    return { ...ticket, ...(await researchWebsite(company.name, site)) }
  },
})
export const saveCompanyResearch = pikkuSessionlessFunc({
  description:
    'Accept sourced facts only once for the current submission and retain prior evidence.',
  input: CompanyReading,
  output: CompanyResult,
  func: async ({ kysely }, data) => saveResearch(kysely, data),
})
export const recoverCompanyResearch = pikkuVoidFunc({
  description: 'Resume interrupted submissions and index missed job captures on this device.',
  func: async ({ kysely }, _data, { rpc }) => {
    const due = await kysely
      .selectFrom('jobApplierCompanies')
      .select('companyId')
      .where('researchDue', '<=', Date.now())
      .executeTakeFirst()
    const rows = await kysely
      .selectFrom('jobApplierApplications as a')
      .innerJoin('jobApplierJobs as j', 'j.jobId', 'a.jobId')
      .select(['a.jobId', 'dataJson', 'captureHash'])
      .execute()
    const indexed = new Map(rows.map((r) => [r.jobId, r]))
    const paths = jobApplierPaths()
    if (
      due ||
      Object.entries(loadCatalog(paths)).some(([id, job]) => {
        const row = indexed.get(id)
        return (
          !row ||
          row.captureHash !== digest(JSON.stringify(job)) ||
          (!JSON.parse(row.dataJson).applied &&
            readJson<{ submitted?: { confirmed?: string } }>(
              join(applicationFolder(id, paths), 'target.json'),
              {},
            ).submitted?.confirmed)
        )
      })
    )
      await rpc.startWorkflow('reconcileApplications', {})
  },
})
