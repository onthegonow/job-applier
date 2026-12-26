import { pikkuWorkflowFunc } from '#pikku/workflow'
import {
  ResearchTicket,
  CompanyResult,
  IndexInput,
  ReconcileResult,
} from '../job-applier/company.schemas.js'
export const researchCompany = pikkuWorkflowFunc({
  description:
    'Research one employer after a confirmed submission. Never perform application actions.',
  auth: false,
  input: ResearchTicket,
  output: CompanyResult,
  func: async (_services, data, { workflow }) => {
    const reading = await workflow.do('Read public company evidence', 'readCompanyWebsite', data, {
      retries: 2,
      retryDelay: '10s',
    })
    return await workflow.do('Save current employer facts', 'saveCompanyResearch', reading, {
      retries: 3,
      retryDelay: '2s',
    })
  },
})
export const reconcileApplications = pikkuWorkflowFunc({
  description: 'Index jobs and applications and recover outstanding company research.',
  auth: false,
  input: IndexInput,
  output: ReconcileResult,
  func: async (_services, data, { workflow }) => {
    const result = await workflow.do(
      'Link companies, jobs and submissions',
      'indexApplicationRecords',
      data,
      { retries: 3, retryDelay: '2s' },
    )
    await Promise.all(
      result.pending.map((ticket) =>
        workflow.do('Research employer ' + ticket.companyId, 'researchCompany', ticket, {
          retries: 0,
        }),
      ),
    )
    return { processed: result.pending.length }
  },
})
