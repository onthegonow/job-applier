import { publishReplies } from '../../job-applier/inbox.js'
import { pikkuSessionlessFunc, pikkuVoidFunc } from '#pikku/function'
import { refuseInPreview } from '../../lib/preview.js'
import {
  OutreachInput,
  OutreachView,
  OutreachTicket,
  OutreachResult,
} from '../../job-applier/outreach.schemas.js'
import { outreach, processOutreach, due, queue } from '../../job-applier/outreach.js'
export const manageOutreach = pikkuSessionlessFunc({
  description: 'Read leads, save a revision or enqueue explicit outreach approvals.',
  auth: false,
  input: OutreachInput,
  output: OutreachView,
  func: async ({ kysely, catalogSheets }, input, { rpc }) => {
    if (input.action === 'approve' || input.action === 'find') refuseInPreview()
    const result = await outreach({ kysely, catalogSheets }, input)
    if (input.action === 'approve' || input.action === 'find')
      await rpc.startWorkflow('linkedinOutreach', {
        mode: input.action === 'approve' ? 'send' : 'find',
      })
    return result
  },
})
export const runOutreachBatch = pikkuSessionlessFunc({
  description: 'Claim one browser session and reconcile LinkedIn outreach.',
  input: OutreachTicket,
  output: OutreachResult,
  func: async ({ kysely, catalogSheets }, { mode }) => {
    const result = await processOutreach({ kysely, catalogSheets }, mode)
    await publishReplies(kysely)
    return result
  },
})
export const recoverOutreach = pikkuVoidFunc({
  description: 'Recover interrupted outreach and check monitored conversations.',
  func: async (_s, _data, { rpc }) => {
    if (due(queue())) await rpc.startWorkflow('linkedinOutreach', { mode: 'recover' })
  },
})
