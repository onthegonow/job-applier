import { pikkuWorkflowFunc } from '#pikku/workflow'
import { InboxTrigger, InboxResult } from '../job-applier/inbox.schemas.js'
export const reviewApplicationInbox = pikkuWorkflowFunc({
  auth: false,
  description: 'Check incoming mail before looking up applications and recording events.',
  input: InboxTrigger,
  output: InboxResult,
  func: async (_, data, { workflow }) => {
    const scan = await workflow.do('Read and classify new mail', 'scanApplicationMail', data, {
      retries: 0,
    })
    const batch = await workflow.do('Attribute relevant mail', 'attributeMail', scan, {
      retries: 2,
      retryDelay: '5s',
    })
    return await workflow.do('Commit inbox events and checkpoint', 'saveInboxEvents', batch, {
      retries: 3,
      retryDelay: '2s',
    })
  },
})
