import type { z } from 'zod'
import { pikkuWorkflowFunc } from '#pikku/workflow'
import { ReplyDecision, ReplyResult, ReplyRun } from '../interviews/interview-reply.schemas.js'

// The compiled graph reads a gate's name only from a literal here. The answering function and the
// Needs-you list use `interviewReplyApproval`, and a test holds the two together.
export const interviewReplyGate = 'Approve the interview reply'

// An email asks for an interview. The assistant proposes times and a draft, the run waits at the
// gate for as long as the person takes, and only a yes for the saved draft is sent. The send is
// asked once: its task is named after the reply and the approved draft, so asking again after a
// usage limit reaches the same task, and one a worker already had is never given out again.
// Afterwards the sent mail is looked at. Found there means sent. Anything else is left unknown
// for the person to settle, and nothing is sent again. A run that dies inside the send fails
// without reaching the catch, and the reply then reads as unknown from Pikku's run itself.
export const interviewReply = pikkuWorkflowFunc({
  description: 'Propose interview times and a reply, wait for the person, then send it once.',
  auth: false,
  input: ReplyRun,
  output: ReplyResult,
  func: async (_services, data, { workflow }): Promise<z.infer<typeof ReplyResult>> => {
    const reply = { replyId: data.replyId }
    try {
      const chosen = await workflow.do(
        'Choose the assistant',
        'pickTextProvider',
        {},
        { retries: 0 },
      )
      const ask = { replyId: data.replyId, provider: chosen.provider }
      let proposing = await workflow.do(
        'Ask for free times and a draft',
        'startReplyProposal',
        ask,
        {
          retries: 2,
          retryDelay: '5s',
        },
      )
      await workflow.waitFor('Wait for the proposal', {
        check: 'checkTextTask',
        input: proposing,
        until: (task) => task.done,
        every: '15s',
        timeout: '12h',
      })
      const proposalLimit = await workflow.do(
        'Check the proposal for a usage limit',
        'checkUsageLimit',
        proposing,
        { retries: 2, retryDelay: '2s' },
      )
      let proposalLimited = proposalLimit.limited
      let proposalWait = proposalLimit.wait
      for (const again of proposalLimit.rounds) {
        if (proposalLimited) {
          await workflow.sleep(`Wait out the usage limit on the proposal ${again}`, proposalWait)
          proposing = await workflow.do(
            `Ask for free times and a draft again ${again}`,
            'startReplyProposal',
            ask,
            { retries: 2, retryDelay: '5s' },
          )
          await workflow.waitFor(`Wait for the proposal again ${again}`, {
            check: 'checkTextTask',
            input: proposing,
            until: (task) => task.done,
            every: '15s',
            timeout: '12h',
          })
          const proposalNext = await workflow.do(
            `Check the proposal for a usage limit again ${again}`,
            'checkUsageLimit',
            proposing,
            { retries: 2, retryDelay: '2s' },
          )
          proposalLimited = proposalNext.limited
          proposalWait = proposalNext.wait
        }
      }
      const proposed = await workflow.do(
        'Save the proposal',
        'saveReplyProposal',
        { replyId: data.replyId, task: proposing },
        { retries: 2, retryDelay: '5s' },
      )
      await workflow.do('Clear the proposal task', 'clearTextTask', proposing, {
        retries: 2,
        retryDelay: '5s',
      })
      if (!proposed.ready) return { outcome: 'unavailable' }

      // No expiry is given, so nothing that waits for the person runs out.
      const decision = await workflow.approval(interviewReplyGate, {
        schema: ReplyDecision,
        approvers: 'any',
      })
      if (decision.status === 'expired' || !decision.data.approve)
        return await workflow.do(
          'Record the decline',
          'endInterviewReply',
          { replyId: data.replyId, outcome: 'declined' },
          { retries: 2, retryDelay: '2s' },
        )

      const send = {
        replyId: data.replyId,
        revision: decision.data.revision,
        provider: chosen.provider,
      }
      let sending = await workflow.do('Send the approved reply', 'sendInterviewReply', send, {
        retries: 0,
      })
      await workflow.waitFor('Wait for the send', {
        check: 'checkTextTask',
        input: sending,
        until: (task) => task.done,
        every: '15s',
        timeout: '12h',
      })
      // Only a limit that stopped the task before any worker had it counts here.
      const sendLimit = await workflow.do(
        'Check the send for a usage limit',
        'checkUsageLimit',
        sending,
        { retries: 2, retryDelay: '2s' },
      )
      let sendLimited = sendLimit.limited
      let sendWait = sendLimit.wait
      for (const again of sendLimit.rounds) {
        if (sendLimited) {
          await workflow.sleep(`Wait out the usage limit on the send ${again}`, sendWait)
          sending = await workflow.do(
            `Ask for the send after the limit ${again}`,
            'sendInterviewReply',
            send,
            { retries: 0 },
          )
          await workflow.waitFor(`Wait for the send after the limit ${again}`, {
            check: 'checkTextTask',
            input: sending,
            until: (task) => task.done,
            every: '15s',
            timeout: '12h',
          })
          const sendNext = await workflow.do(
            `Check the send for a usage limit again ${again}`,
            'checkUsageLimit',
            sending,
            { retries: 2, retryDelay: '2s' },
          )
          sendLimited = sendNext.limited
          sendWait = sendNext.wait
        }
      }
      const asked = await workflow.do(
        'Record the send',
        'recordReplySend',
        { replyId: data.replyId, task: sending },
        { retries: 2, retryDelay: '2s' },
      )
      await workflow.do('Clear the send task', 'clearTextTask', sending, {
        retries: 2,
        retryDelay: '5s',
      })
      if (!asked.check) return { outcome: 'notSent' }

      let checking = await workflow.do(
        'Look for the reply in the sent mail',
        'startReplyCheck',
        ask,
        {
          retries: 2,
          retryDelay: '5s',
        },
      )
      await workflow.waitFor('Wait for the look at the sent mail', {
        check: 'checkTextTask',
        input: checking,
        until: (task) => task.done,
        every: '15s',
        timeout: '12h',
      })
      const checkLimit = await workflow.do(
        'Check the look for a usage limit',
        'checkUsageLimit',
        checking,
        { retries: 2, retryDelay: '2s' },
      )
      let checkLimited = checkLimit.limited
      let checkWait = checkLimit.wait
      for (const again of checkLimit.rounds) {
        if (checkLimited) {
          await workflow.sleep(`Wait out the usage limit on the look ${again}`, checkWait)
          checking = await workflow.do(
            `Look for the reply in the sent mail again ${again}`,
            'startReplyCheck',
            ask,
            { retries: 2, retryDelay: '5s' },
          )
          await workflow.waitFor(`Wait for the look at the sent mail again ${again}`, {
            check: 'checkTextTask',
            input: checking,
            until: (task) => task.done,
            every: '15s',
            timeout: '12h',
          })
          const checkNext = await workflow.do(
            `Check the look for a usage limit again ${again}`,
            'checkUsageLimit',
            checking,
            { retries: 2, retryDelay: '2s' },
          )
          checkLimited = checkNext.limited
          checkWait = checkNext.wait
        }
      }
      const settled = await workflow.do(
        'Settle the reply',
        'settleReplySend',
        { replyId: data.replyId, task: checking },
        { retries: 2, retryDelay: '2s' },
      )
      await workflow.do('Clear the look', 'clearTextTask', checking, {
        retries: 2,
        retryDelay: '5s',
      })
      return settled
    } catch {
      await workflow.do('Settle the interrupted reply', 'settleInterruptedReply', reply, {
        retries: 2,
        retryDelay: '2s',
      })
      throw new Error('The interview reply did not finish')
    }
  },
})
