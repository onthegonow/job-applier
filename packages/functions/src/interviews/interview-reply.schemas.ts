import { z } from 'zod'
import { JobId } from '../functions/applications/application-cli.schemas.js'
import { StartedTextTask } from '../functions/assistant/text-task.schemas.js'

/** The name of the gate, so the answer lands on the gate the workflow opened. */
export const interviewReplyApproval = 'Approve the interview reply'

const replyId = z.string().min(1).max(100)
const revision = z.number().int().nonnegative()

/** What the workflow keeps between its steps: IDs and numbers, never an address or text. */
export const ReplyRun = z.object({ replyId, jobId: JobId })
export const ReplyAsk = z.object({ replyId, provider: z.string() })
export const ReplyTask = z.object({ replyId, task: StartedTextTask })
export const ReplyProposed = z.object({ ready: z.boolean() })
/** The person's answer at the gate. A yes names the revision it approved. */
export const ReplyDecision = z.object({ approve: z.boolean(), revision })
export const ReplySend = z.object({ replyId, revision, provider: z.string() })
/** `check` is false when nothing was asked of a worker, so nothing can have gone out. */
export const ReplySendAsked = z.object({ check: z.boolean() })
export const ReplyOutcome = z.enum([
  'sent',
  'uncertain',
  'notSent',
  'declined',
  'unavailable',
  'failed',
])
export const ReplyKey = z.object({ replyId })
export const ReplyEnd = z.object({ replyId, outcome: ReplyOutcome })
export const ReplyResult = z.object({ outcome: ReplyOutcome })

/** A time the assistant found free, with its offset. */
export const ReplyTime = z.object({
  start: z.iso.datetime({ offset: true }),
  end: z.iso.datetime({ offset: true }),
})
export const ProposalAnswer = z.object({
  /** The address of the account the assistant read. */
  mailbox: z.string(),
  times: z.array(ReplyTime).max(3),
  draft: z.string().trim().min(1).max(4000),
})
export const SendAnswer = z.object({ sent: z.boolean() })
export const SentCheckAnswer = z.object({ mailbox: z.string(), found: z.boolean() })

export const ReplyState = z.enum(['proposing', 'review', 'sending', ...ReplyOutcome.options])
export const ReplyView = z.object({
  id: replyId,
  jobId: JobId,
  state: ReplyState,
  times: z.array(ReplyTime),
  draft: z.string(),
  revision,
  sender: z.string(),
  subject: z.string(),
  /** Epoch milliseconds. */
  receivedAt: z.number(),
  url: z.string(),
})
export const ReplyListInput = z.object({})
/** Replies that wait for the person or are under way, then the ten that ended last. */
export const ReplyList = z.object({ replies: z.array(ReplyView) })
export const ReplyDraftInput = z.object({
  id: replyId,
  /** The revision the edit was made on. */
  revision,
  draft: ProposalAnswer.shape.draft,
})
export const ReplyDraftOutput = z.object({ revision })
export const ReplyDecisionInput = z.object({ id: replyId, approve: z.boolean(), revision })
export const ReplySettleInput = z.object({ id: replyId, sent: z.boolean() })
export const ReplyStarted = z.object({ started: z.number().int() })
