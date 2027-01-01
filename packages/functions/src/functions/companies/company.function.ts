import { ConflictError } from '#pikku/error'
import { pikkuSessionlessFunc, pikkuVoidFunc } from '#pikku/function'
import {
  CompanyInput,
  CompanyProfile,
  CompanyReading,
  CompanyResult,
  IndexInput,
  IndexResult,
  LookUpCompanyInput,
  LookUpCompanyOutput,
  ResearchStarted,
  ResearchTicket,
  WebsiteAnswered,
  WebsiteAsked,
  WebsiteFound,
} from '../../job-applier/company.schemas.js'
import {
  askForResearch,
  lookupOf,
  readProfile,
  saveResearch,
  siteOfCompany,
} from '../../job-applier/companies.js'
import { askForWebsite, keepWebsite } from '../../job-applier/company-website.js'
import { linkCompany } from '../../health-outreach/prospects.js'
import { researchWebsite } from '../../job-applier/company-research.js'
import { importJobs } from '../../job-applier/tracker.js'
import { queueEmployers } from '../../scoring/staying.js'
import { researchOnce, settleResearch } from '../../job-applier/company-start.js'
import { nextRun } from '../../lib/start-once.js'

export const OptionalProfile = CompanyProfile.nullable()
export const readCompanyProfile = pikkuSessionlessFunc({
  description: 'Load one shared employer profile from the local database.',
  auth: false,
  readonly: true,
  input: CompanyInput,
  output: OptionalProfile,
  func: async ({ kysely }, { companyId }) => readProfile(kysely, companyId),
})
export const lookUpCompany = pikkuSessionlessFunc({
  description:
    'Fetch what the website of a company or a clinic says of it, when the person asks. It only reads.',
  tags: ['outbound'],
  auth: false,
  input: LookUpCompanyInput,
  output: LookUpCompanyOutput,
  func: async ({ kysely }, input, { rpc }) => {
    const companyId =
      'companyId' in input ? input.companyId : await linkCompany(kysely, input.domain)
    const ticket = await askForResearch(kysely, companyId, 'again' in input && input.again)
    if (ticket) await rpc.invoke('startCompanyResearch', ticket)
    const company = await kysely
      .selectFrom('jobApplierCompanies')
      .select(['researchedAt', 'researchKey', 'researchDue'])
      .where('companyId', '=', companyId)
      .executeTakeFirstOrThrow()
    return { companyId, lookup: lookupOf(company) }
  },
})
export const indexApplicationRecords = pikkuSessionlessFunc({
  description:
    'Link archived jobs to employers, reconcile receipts and return unfinished employer research.',
  input: IndexInput,
  output: IndexResult,
  func: async ({ kysely, workflowRunService }) => {
    await importJobs(kysely)
    await queueEmployers(kysely, workflowRunService)
    // Read back from the rows, so a repeated step still returns what the first attempt saved.
    const rows = await kysely
      .selectFrom('jobApplierCompanies')
      .select(['companyId', 'researchKey'])
      .where('researchDue', 'is not', null)
      .execute()
    return {
      pending: rows.flatMap(({ companyId, researchKey }) =>
        researchKey ? [{ companyId, idempotencyKey: researchKey }] : [],
      ),
    }
  },
})
export const askCompanyWebsite = pikkuSessionlessFunc({
  description: 'Ask the assistant for the website of a company when none is known.',
  input: ResearchTicket,
  output: WebsiteAsked,
  func: async ({ kysely }, ticket, { workflowStep }) => {
    if (!workflowStep) throw new ConflictError('This runs only as a workflow step')
    return askForWebsite(kysely, ticket, workflowStep)
  },
})
export const saveCompanyWebsite = pikkuSessionlessFunc({
  description: 'Keep the website the assistant named, once its own page gives the company’s name.',
  input: WebsiteAnswered,
  output: WebsiteFound,
  func: async ({ kysely }, answered) => keepWebsite(kysely, answered),
})
export const readCompanyWebsite = pikkuSessionlessFunc({
  description: 'Read public employer pages and extract facts with financing and workforce sources.',
  input: ResearchTicket,
  output: CompanyReading,
  func: async ({ kysely }, ticket) => {
    const company = await kysely
      .selectFrom('jobApplierCompanies')
      .select(['companyId', 'name', 'website'])
      .where('companyId', '=', ticket.companyId)
      .where('researchKey', '=', ticket.idempotencyKey)
      .where('researchDue', 'is not', null)
      .executeTakeFirst()
    const site = company && siteOfCompany(company)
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
export const settleCompanyResearch = pikkuSessionlessFunc({
  description: 'Stop showing an employer lookup as queued once it has ended.',
  input: ResearchTicket,
  output: CompanyResult,
  func: async ({ kysely }, ticket) => settleResearch(kysely, ticket),
})
export const startCompanyResearch = pikkuSessionlessFunc({
  description: 'Give one submission its own employer lookup, at most once.',
  input: ResearchTicket,
  output: ResearchStarted,
  func: async ({ kysely, workflowService }, ticket, { rpc }) => {
    const next = await nextRun({ kysely, workflowService }, researchOnce(ticket))
    if (next.start) {
      await rpc.startWorkflow('researchCompany', ticket, next.start).catch(async (error) => {
        if (!(await workflowService?.getRun(next.runId))) throw error
      })
      return { started: true }
    }
    // A crash can end a run without its catch, and Pikku can remove an old one. Neither may look queued.
    const run = await workflowService?.getRun(next.runId)
    if (!run || ['completed', 'failed', 'cancelled'].includes(run.status))
      await settleResearch(kysely, ticket)
    return { started: false }
  },
})
// Called at launch and hourly, because receipts and captures can also be saved by the
// command line tool and agents, which cannot start work in this app.
export const recoverCompanyResearch = pikkuVoidFunc({
  description: 'Start indexing of job captures and receipts saved on this device.',
  func: async (_services, _data, { rpc }) => {
    await rpc.startWorkflow('reconcileApplications', {})
  },
})
