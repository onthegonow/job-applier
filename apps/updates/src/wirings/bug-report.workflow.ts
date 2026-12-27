import { wireScheduler } from '#pikku/scheduler'
import { pikkuWorkflowFunc } from '#pikku/workflow'
import { mailKeptBugReports } from '../functions/bug-report.function.js'
import { NoInput, UnmailedReports } from '../updates.schemas.js'

export const mailBugReports = pikkuWorkflowFunc({
  description: 'Mail the kept bug reports to the owner. One that fails does not stop the others.',
  auth: false,
  input: NoInput,
  output: UnmailedReports,
  func: async (_services, _data, { workflow }) => {
    const found = await workflow.do(
      'Find the reports to mail',
      'findUnmailedReports',
      {},
      {
        retries: 2,
        retryDelay: '5s',
      },
    )
    await Promise.all(
      found.reports.map((report) =>
        workflow.do(`Mail report ${report.id}`, 'mailBugReport', report, { retries: 0 }),
      ),
    )
    return found
  },
})

wireScheduler({ name: 'mailKeptBugReports', schedule: '10 * * * *', func: mailKeptBugReports })
