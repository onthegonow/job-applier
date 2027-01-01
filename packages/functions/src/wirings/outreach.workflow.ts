import { pikkuWorkflowFunc } from '#pikku/workflow'
import {
  OutreachDrafted,
  OutreachJob,
  OutreachTicket,
  OutreachResult,
} from '../job-applier/outreach.schemas.js'
// A send is never repeated. If one fails, the catch settles this run's leads. If the app dies
// inside a step that asks for one, Pikku fails the run without reaching the catch, and the next
// run that monitorOutreach starts settles them in "Choose approved messages". If it dies while a
// desktop assistant works, the run goes on waiting after the restart. The waits are long because
// that assistant may be closed, and the wait for the browser is longer so it outlasts one.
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
        await workflow.sleep('Collect simultaneous approvals', `${data.approvalSeconds ?? 15}s`)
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
        every: '30s',
        timeout: '24h',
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
          const sending = await workflow.do(
            `Send approved message to ${message.id}`,
            'sendOutreachMessage',
            {
              runId: workflow.runId,
              jobId: message.jobId,
              id: message.id,
              revision: message.revision,
              waits: true,
            },
            { retries: 0 },
          )
          if (sending.task) {
            await workflow.do(
              `Wait for the message to ${message.id}`,
              'waitForTextTask',
              sending.task,
              {
                retries: 2,
                retryDelay: '2s',
                compensate: false,
              },
            )
            await workflow.do(
              `Record the message to ${message.id}`,
              'saveOutreachSend',
              {
                runId: workflow.runId,
                jobId: message.jobId,
                id: message.id,
                revision: message.revision,
                task: sending.task,
              },
              { retries: 2, retryDelay: '2s' },
            )
            await workflow.do(`Clear the task for ${message.id}`, 'clearTextTask', sending.task, {
              retries: 2,
              retryDelay: '2s',
            })
          }
          processed = true
        }
      }
      if (data.mode === 'find' && data.jobId) {
        const finding = await workflow.do(
          'Discover connections without sending',
          'searchOutreachLeads',
          { runId: workflow.runId, jobId: data.jobId, search: 'find', waits: true },
          { retries: 0 },
        )
        if (finding.task) {
          await workflow.do('Wait for the people found', 'waitForTextTask', finding.task, {
            retries: 2,
            retryDelay: '2s',
            compensate: false,
          })
          const found = await workflow.do(
            'Save the people found',
            'saveOutreachSearch',
            { runId: workflow.runId, jobId: data.jobId, task: finding.task },
            { retries: 2, retryDelay: '2s' },
          )
          processed = found.checked
          await workflow.do('Clear the search task', 'clearTextTask', finding.task, {
            retries: 2,
            retryDelay: '2s',
          })
        }
      }
      if (data.mode === 'recover') {
        const due = await workflow.do('See what is due', 'findOutreachReplyChecks', null, {
          retries: 2,
          retryDelay: '2s',
        })
        for (const jobId of due.jobIds) {
          const checking = await workflow.do(
            `Search again for ${jobId}`,
            'searchOutreachLeads',
            { runId: workflow.runId, jobId: jobId, search: 'find', waits: true },
            { retries: 0 },
          )
          if (checking.task) {
            await workflow.do(
              `Wait for the search for ${jobId}`,
              'waitForTextTask',
              checking.task,
              {
                retries: 2,
                retryDelay: '2s',
                compensate: false,
              },
            )
            await workflow.do(
              `Save the search for ${jobId}`,
              'saveOutreachSearch',
              { runId: workflow.runId, jobId: jobId, task: checking.task },
              { retries: 2, retryDelay: '2s' },
            )
            await workflow.do(`Clear the search for ${jobId}`, 'clearTextTask', checking.task, {
              retries: 2,
              retryDelay: '2s',
            })
          }
          processed = true
        }
        // One look for all applications. It only reads, but it is not asked twice.
        if (due.check) {
          const checking = await workflow.do('Check LinkedIn', 'checkLinkedIn', run, { retries: 0 })
          if (checking.task) {
            await workflow.do('Wait for the LinkedIn check', 'waitForTextTask', checking.task, {
              retries: 2,
              retryDelay: '2s',
              compensate: false,
            })
            await workflow.do(
              'Save the LinkedIn check',
              'saveLinkedInCheck',
              { runId: workflow.runId, task: checking.task },
              { retries: 2, retryDelay: '2s' },
            )
            await workflow.do('Clear the LinkedIn check', 'clearTextTask', checking.task, {
              retries: 2,
              retryDelay: '2s',
            })
          }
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

// It needs no browser, so it is a run of its own: a search or a send never waits for it. It is
// started after each outreach run and at launch, for whoever has no draft by then.
export const writeOutreachDrafts = pikkuWorkflowFunc({
  description:
    'Read where the people found for one application work, and write a draft for each, from the messages the person approved before.',
  auth: false,
  input: OutreachJob,
  output: OutreachDrafted,
  func: async (_services, data, { workflow }) => {
    // First, because a draft is written to somebody as part of their own company.
    const reading = await workflow.do(
      'Ask where they work',
      'askOutreachCompanies',
      { runId: workflow.runId, jobId: data.jobId },
      { retries: 10, retryDelay: '1s' },
    )
    if (reading.task) {
      try {
        await workflow.do('Wait for their companies', 'waitForTextTask', reading.task, {
          retries: 2,
          retryDelay: '2s',
          compensate: false,
        })
        await workflow.do(
          'Save their companies',
          'saveOutreachCompanies',
          { jobId: data.jobId, task: reading.task },
          { retries: 2, retryDelay: '5s' },
        )
        await workflow.do('Clear the question', 'clearTextTask', reading.task, {
          retries: 2,
          retryDelay: '5s',
        })
      } catch (error) {
        await workflow.do('Settle the failed question', 'clearTextTask', reading.task, {
          retries: 2,
          retryDelay: '5s',
        })
        throw new Error((error as Error).message)
      }
    }
    const drafting = await workflow.do(
      'Ask for the drafts',
      'draftOutreachNotes',
      { runId: workflow.runId, jobId: data.jobId },
      { retries: 10, retryDelay: '1s' },
    )
    let drafted = 0
    if (drafting.task) {
      try {
        await workflow.do('Wait for the drafts', 'waitForTextTask', drafting.task, {
          retries: 2,
          retryDelay: '2s',
          compensate: false,
        })
        const saved = await workflow.do(
          'Save the drafts',
          'saveOutreachDrafts',
          { jobId: data.jobId, task: drafting.task },
          { retries: 2, retryDelay: '5s' },
        )
        drafted = saved.drafted
        await workflow.do('Clear the task text', 'clearTextTask', drafting.task, {
          retries: 2,
          retryDelay: '5s',
        })
      } catch (error) {
        await workflow.do('Settle the failed task', 'clearTextTask', drafting.task, {
          retries: 2,
          retryDelay: '5s',
        })
        throw new Error((error as Error).message)
      }
    }
    return { drafted }
  },
})
