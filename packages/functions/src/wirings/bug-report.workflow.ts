import { wireScheduler } from '#pikku/scheduler'
import { pikkuWorkflowFunc } from '#pikku/workflow'
import {
  BugReportId,
  BugReportSent,
  resendBugReports,
} from '../functions/app/bug-report.function.js'

export const resendBugReport = pikkuWorkflowFunc({
  description:
    'Send one kept bug report again until it arrives. After a day the hourly check starts anew.',
  auth: false,
  input: BugReportId,
  output: BugReportSent,
  func: async (_services, data, { workflow }) => {
    const arrival = await workflow.waitFor('Send it until it arrives', {
      check: 'deliverBugReport',
      input: data,
      until: (report) => report.sent,
      every: '15min',
      timeout: '1d',
    })
    return { sent: !arrival.timedOut }
  },
})

wireScheduler({ name: 'resendBugReports', schedule: '20 * * * *', func: resendBugReports })
