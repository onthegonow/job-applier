import { pikkuWorkflowFunc } from '#pikku/workflow'
import { OutreachTicket, OutreachResult } from '../job-applier/outreach.schemas.js'
// A send is never repeated. If one fails, the catch settles this run's leads. If the app dies
// during one, Pikku fails the run without reaching the catch, and the next run that
// monitorOutreach starts settles them in "Choose approved messages".
export const linkedinOutreach = pikkuWorkflowFunc({
  description:
    'Batch approvals, discover leads and monitor replies in one browser session at a time.',
  auth: false,
  input: OutreachTicket,
  output: OutreachResult,
  func: async (_s, data, { workflow }) => {
    const run = { runId: workflow.runId }
    let processed = false
    try {
      if (data.mode === 'send') {
        await workflow.sleep('Collect simultaneous approvals', '15s')
        await workflow.waitFor('Wait for the last approval', {
          check: 'checkOutreachApprovals',
          input: run,
          until: (r) => r.ready,
          every: '2s',
          timeout: '5min',
        })
      }
      const browser = await workflow.waitFor('Wait for the browser', {
        check: 'reserveOutreachBrowser',
        input: run,
        until: (r) => r.ready,
        every: '15s',
        timeout: '2h',
      })
      if (browser.timedOut) throw new Error('busy')
      if (data.mode !== 'find') {
        const chosen = await workflow.do(
          'Choose approved messages',
          'chooseOutreachMessages',
          run,
          { retries: 2, retryDelay: '2s' },
        )
        const checked = await workflow.do(
          'Check recipients',
          'checkOutreachRecipients',
          { runId: workflow.runId, messages: chosen.messages },
          { retries: 2, retryDelay: '2s' },
        )
        for (const message of checked.messages) {
          await workflow.do(
            `Send approved message to ${message.id}`,
            'sendOutreachMessage',
            {
              runId: workflow.runId,
              jobId: message.jobId,
              id: message.id,
              revision: message.revision,
            },
            { retries: 0 },
          )
          processed = true
        }
      }
      if (data.mode === 'find' && data.jobId) {
        const found = await workflow.do(
          'Discover connections without sending',
          'searchOutreachLeads',
          { runId: workflow.runId, jobId: data.jobId, search: 'find' },
          { retries: 0 },
        )
        processed = found.checked
      }
      if (data.mode === 'recover') {
        const due = await workflow.do(
          'Find conversations to check',
          'findOutreachReplyChecks',
          null,
          { retries: 2, retryDelay: '2s' },
        )
        for (const jobId of due.jobIds) {
          await workflow.do(
            `Check replies for ${jobId}`,
            'searchOutreachLeads',
            { runId: workflow.runId, jobId: jobId, search: 'monitor' },
            { retries: 0 },
          )
          processed = true
        }
      }
      await workflow.do('Publish replies and release the browser', 'finishOutreach', run, {
        retries: 2,
        retryDelay: '2s',
      })
    } catch (e) {
      await workflow.do(
        'Settle interrupted outreach',
        'settleInterruptedOutreach',
        { runId: workflow.runId, reason: (e as Error).message },
        { retries: 2, retryDelay: '2s' },
      )
      throw new Error('LinkedIn outreach did not finish')
    }
    return { processed }
  },
})
