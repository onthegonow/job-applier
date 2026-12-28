import { ConflictError, ServiceUnavailableError } from '#pikku/error'
import { pikkuSessionlessFunc } from '#pikku/function'
import {
  beginSend,
  checkPrompt,
  claimReply,
  decideReply,
  endReply,
  listReplies,
  openReplies,
  proposalPrompt,
  replyWork,
  saveDraft,
  saveProposal,
  sendPrompt,
  settleByPerson,
  settleInterrupted,
  settleSend,
} from '../../interviews/interview-reply.js'
import {
  interviewReplyApproval,
  ProposalAnswer,
  ReplyAsk,
  ReplyDecisionInput,
  ReplyDraftInput,
  ReplyDraftOutput,
  ReplyEnd,
  ReplyList,
  ReplyListInput,
  ReplyProposed,
  ReplyKey,
  ReplyResult,
  ReplySend,
  ReplySendAsked,
  ReplySettleInput,
  ReplyStarted,
  ReplyTask,
  SendAnswer,
  SentCheckAnswer,
} from '../../interviews/interview-reply.schemas.js'
import { settings } from '../../job-applier/inbox.js'
import { nextRun } from '../../lib/start-once.js'
import { collectTask, ProviderError, startTask } from '../../providers/registry.js'
import { automationRefusal } from '../../providers/settings.js'
import { StartedTextTask } from '../../schemas/assistant/text-task.schemas.js'

// The steps of `interview-reply.workflow.ts`. They carry IDs and numbers. The request, the
// calendar and the draft are only in the task's prompt, which is deleted once its answer is saved.
const request = { effort: 'medium', tools: [], deadlineMs: 20 * 60_000 } as const
const stepOnly = 'This runs only as a workflow step'

export const startInterviewReplies = pikkuSessionlessFunc({
  description: 'Start a reply for each new email that asks for an interview.',
  tags: ['outbound'],
  auth: false,
  input: ReplyListInput,
  output: ReplyStarted,
  func: async ({ kysely, workflowService }, _input, { rpc }) => {
    const { mailbox } = settings()
    if (!mailbox || !workflowService || automationRefusal()) return { started: 0 }
    let started = 0
    // Saved before any run is started, so a start that is lost is made up on the next call.
    for (const { id, jobId } of await openReplies(kysely, mailbox)) {
      const next = await nextRun({ kysely, workflowService }, replyWork(id))
      if (!next.start) continue
      try {
        await rpc.startWorkflow('interviewReply', { replyId: id, jobId }, next.start)
        started++
      } catch (error) {
        if (!(await workflowService.getRun(next.runId))) throw error
      }
    }
    return { started }
  },
})

export const startReplyProposal = pikkuSessionlessFunc({
  description: 'Ask the assistant to read the request and the calendar, and to propose a reply.',
  auth: false,
  input: ReplyAsk,
  output: StartedTextTask,
  func: async ({ kysely }, { replyId, provider }, { workflowStep }) => {
    if (!workflowStep) throw new ConflictError(stepOnly)
    const row = await claimReply(kysely, replyId, workflowStep.runId)
    return startTask(
      kysely,
      {
        ...request,
        // The same on every attempt of this step, so a restart finds the task it started.
        taskId: workflowStep.invocationId,
        runId: workflowStep.runId,
        capability: 'connector.calendar.read',
        prompt: await proposalPrompt(kysely, row),
        schema: ProposalAnswer,
        signal: new AbortController().signal,
      },
      provider,
    )
  },
})

export const saveReplyProposal = pikkuSessionlessFunc({
  description: 'Save the proposed times and the draft for the person to review.',
  auth: false,
  input: ReplyTask,
  output: ReplyProposed,
  func: async ({ kysely }, { replyId, task }, { workflowStep }) => {
    if (!workflowStep) throw new ConflictError(stepOnly)
    const row = await claimReply(kysely, replyId, workflowStep.runId)
    try {
      await saveProposal(kysely, row, await collectTask(kysely, task, ProposalAnswer))
      return { ready: true }
    } catch (error) {
      // An assistant that cannot read a calendar is no failure: there is simply no proposal.
      const code = error instanceof ProviderError ? error.code : null
      if (code !== 'unavailable' && code !== 'needs_user') throw error
      await endReply(kysely, replyId, 'unavailable')
      return { ready: false }
    }
  },
})

export const endInterviewReply = pikkuSessionlessFunc({
  description: 'Record how a reply ended when nothing was sent.',
  auth: false,
  input: ReplyEnd,
  output: ReplyResult,
  func: async ({ kysely }, { replyId, outcome }) => {
    await endReply(kysely, replyId, outcome)
    return { outcome }
  },
})

export const sendInterviewReply = pikkuSessionlessFunc({
  description: 'Ask the assistant to send the reply the person approved, once.',
  tags: ['outbound'],
  auth: false,
  input: ReplySend,
  output: StartedTextTask,
  func: async ({ kysely }, { replyId, revision, provider }, { workflowStep }) => {
    if (!workflowStep) throw new ConflictError(stepOnly)
    const row = await beginSend(kysely, replyId, revision, workflowStep.runId)
    return startTask(
      kysely,
      {
        ...request,
        // From the reply and the approved draft, never from the step: asking again after a usage
        // limit reaches the same task, and one a worker already had is never given out again.
        taskId: `interview-reply:${replyId}:${revision}:send`,
        runId: workflowStep.runId,
        capability: 'connector.gmail.send',
        prompt: sendPrompt(row),
        schema: SendAnswer,
        signal: new AbortController().signal,
      },
      provider,
    )
  },
})

export const recordReplySend = pikkuSessionlessFunc({
  description: 'Say whether a worker had the send, so the sent mail must be looked at.',
  auth: false,
  input: ReplyTask,
  output: ReplySendAsked,
  func: async ({ kysely }, { replyId, task }) => {
    try {
      // The worker's own word is not the proof. The sent mail is.
      await collectTask(kysely, task, SendAnswer)
    } catch (error) {
      if (!(error instanceof ProviderError)) throw error
      if (error.error.effects === 'none') {
        await endReply(kysely, replyId, 'notSent')
        return { check: false }
      }
    }
    return { check: true }
  },
})

export const startReplyCheck = pikkuSessionlessFunc({
  description: 'Ask the assistant to look for the reply in the sent mail, changing nothing.',
  auth: false,
  input: ReplyAsk,
  output: StartedTextTask,
  func: async ({ kysely }, { replyId, provider }, { workflowStep }) => {
    if (!workflowStep) throw new ConflictError(stepOnly)
    const row = await claimReply(kysely, replyId, workflowStep.runId)
    return startTask(
      kysely,
      {
        ...request,
        taskId: workflowStep.invocationId,
        runId: workflowStep.runId,
        capability: 'connector.gmail.read',
        prompt: checkPrompt(row),
        schema: SentCheckAnswer,
        signal: new AbortController().signal,
      },
      provider,
    )
  },
})

export const settleReplySend = pikkuSessionlessFunc({
  description: 'Mark the reply sent when it is in the sent mail, and unknown when it is not.',
  auth: false,
  input: ReplyTask,
  output: ReplyResult,
  func: async ({ kysely }, { replyId, task }, { workflowStep }) => {
    if (!workflowStep) throw new ConflictError(stepOnly)
    const row = await claimReply(kysely, replyId, workflowStep.runId)
    const answer = await collectTask(kysely, task, SentCheckAnswer).catch((error) => {
      if (error instanceof ProviderError) return null
      throw error
    })
    return settleSend(kysely, row, answer)
  },
})

export const settleInterruptedReply = pikkuSessionlessFunc({
  description: 'End a reply whose run stopped: unknown once a send was asked for.',
  auth: false,
  input: ReplyKey,
  output: ReplyKey,
  func: async ({ kysely }, { replyId }, { workflowStep }) => {
    if (!workflowStep) throw new ConflictError(stepOnly)
    await settleInterrupted(kysely, replyId, workflowStep.runId)
    return { replyId }
  },
})

export const getInterviewReplies = pikkuSessionlessFunc({
  mcp: true,
  description: 'List the prepared interview replies with their proposed times and drafts.',
  auth: false,
  readonly: true,
  input: ReplyListInput,
  output: ReplyList,
  func: async ({ kysely, workflowService }) => ({
    replies: await listReplies(kysely, workflowService),
  }),
})

export const saveInterviewReplyDraft = pikkuSessionlessFunc({
  mcp: true,
  description: 'Save the person’s edit of a reply draft as a new revision.',
  auth: false,
  input: ReplyDraftInput,
  output: ReplyDraftOutput,
  func: async ({ kysely, workflowService }, edit) => saveDraft(kysely, workflowService, edit),
})

export const decideInterviewReply = pikkuSessionlessFunc({
  mcp: true,
  description:
    'Give the person’s yes or no to a prepared interview reply. A yes must name the revision of the draft as it is saved, and sends that draft once. Only the person decides: never answer for them.',
  tags: ['outbound'],
  auth: false,
  input: ReplyDecisionInput,
  func: async ({ kysely, workflowService }, decision) => {
    if (!workflowService) throw new ServiceUnavailableError('Workflow storage unavailable.')
    const runId = await decideReply(kysely, workflowService, decision)
    const history = await workflowService.getRunHistory(runId)
    const gate = '__workflow_approval:' + interviewReplyApproval
    // The run may still be on its way to the gate. The person answers again in a moment.
    if (!history.some((step) => step.stepName === gate && step.status === 'running'))
      throw new ConflictError('This reply is not ready for your answer yet.')
    const { approve, revision } = decision
    await workflowService.approveStep(runId, interviewReplyApproval, { approve, revision })
  },
})

export const settleInterviewReplySend = pikkuSessionlessFunc({
  mcp: true,
  description:
    'Record what the person found in their sent mail: an unconfirmed interview reply went out, or it did not.',
  auth: false,
  input: ReplySettleInput,
  func: async ({ kysely, workflowService }, settled) =>
    settleByPerson(kysely, workflowService, settled),
})
