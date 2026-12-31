import { pikkuWorkflowFunc } from '#pikku/workflow'
import {
  ResearchTicket,
  CompanyResult,
  IndexInput,
  ReconcileResult,
} from '../job-applier/company.schemas.js'
export const researchCompany = pikkuWorkflowFunc({
  description:
    'Research one company after a confirmed submission or when the person asks. Never perform application actions.',
  auth: false,
  input: ResearchTicket,
  output: CompanyResult,
  func: async (_services, data, { workflow }) => {
    try {
      let reading = null
      try {
        reading = await workflow.do('Read public company evidence', 'readCompanyWebsite', data, {
          retries: 2,
          retryDelay: '10s',
        })
      } catch (error) {
        if (data.asked) throw new Error((error as Error).message)
        await workflow.sleep('Give the website an hour to recover', '1h')
        reading = await workflow.do('Read the company website again', 'readCompanyWebsite', data, {
          retries: 2,
          retryDelay: '10s',
        })
      }
      return await workflow.do('Save current employer facts', 'saveCompanyResearch', reading, {
        retries: 3,
        retryDelay: '2s',
      })
    } catch (error) {
      await workflow.do('Settle the failed lookup', 'settleCompanyResearch', data, {
        retries: 3,
        retryDelay: '2s',
      })
      throw new Error((error as Error).message)
    }
  },
})
export const reconcileApplications = pikkuWorkflowFunc({
  description: 'Index jobs and applications, start unfinished company research and score new jobs.',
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
    // Each employer has its own run, so one failed lookup shows there and stops nobody else.
    await Promise.all(
      result.pending.map((ticket) =>
        workflow.do('Start research for ' + ticket.companyId, 'startCompanyResearch', ticket, {
          retries: 2,
          retryDelay: '2s',
        }),
      ),
    )
    // Last, so that it sees every job linked above.
    await workflow.do(
      'Start scoring new jobs',
      'startJobScoring',
      {},
      { retries: 2, retryDelay: '2s' },
    )
    return { processed: result.pending.length }
  },
})
