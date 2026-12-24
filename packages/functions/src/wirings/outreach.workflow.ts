import { pikkuWorkflowFunc } from '#pikku/workflow'
import { OutreachTicket, OutreachResult } from '../job-applier/outreach.schemas.js'
export const linkedinOutreach = pikkuWorkflowFunc({
  description:
    'Batch approvals, discover leads and monitor replies in one browser session at a time.',
  auth: false,
  input: OutreachTicket,
  output: OutreachResult,
  func: async (_s, data, { workflow }) => {
    if (data.wait) await workflow.sleep('Collect simultaneous approvals', '15s')
    return await workflow.do('Verify recipients and process pending work', 'runOutreachBatch', data)
  },
})
