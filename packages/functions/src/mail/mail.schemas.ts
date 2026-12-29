import { z } from 'zod'
import { ErrorCode } from '../providers/contract.js'
import { JobId } from '../schemas/applications/application-cli.schemas.js'

export const MailItemKind = z.enum([
  'receipt',
  'interview_requested',
  'interview_scheduled',
  'interview_cancelled',
  'offer',
  'rejection',
  'recruiter',
  'accepted',
  'message',
  'other',
])
export const MailDirection = z.enum(['received', 'sent'])
export const MailState = z.enum(['filed', 'review', 'dismissed'])
export const MovesForward = z.enum(['yes', 'no', 'unclear'])
export const MailItem = z.object({
  messageId: z.string().min(1).max(200),
  threadId: z.string().min(1).max(200),
  direction: MailDirection,
  sentAt: z.number().int().nonnegative(),
  sender: z.string().max(500),
  subject: z.string().max(1000),
  kind: MailItemKind,
  summary: z.string().trim().min(1).max(280),
  jobId: JobId.nullable(),
  candidates: z.array(JobId).max(5),
  state: MailState,
  movesForward: MovesForward,
  /** True when the app found the agent's quote in the message itself. */
  quoteChecked: z.boolean().default(false),
  /** The outreach contact it is from or about. */
  contact: z.string().max(1000).nullable().default(null),
})
export type MailItem = z.infer<typeof MailItem>

// What a mail check keeps between its steps: IDs, times and counts, never an address or text.
export const MailCheckInput = z.object({ manual: z.boolean() })
export const MailCheck = z.object({
  /** A hash of the address. */
  mailbox: z.string(),
  until: z.number(),
  turns: z.array(z.number()),
})
export const MailTurn = z.object({ mailbox: z.string(), until: z.number() })
export const MailTask = z.object({
  taskId: z.string(),
  provider: z.string(),
  start: z.number(),
  end: z.number(),
  /** How many messages of this window were stored before. */
  saved: z.number(),
  /** Message IDs, when the app read the mail itself. */
  supplied: z.array(z.string()).optional(),
  more: z.boolean().optional(),
})
export const MailAsked = z.discriminatedUnion('asked', [
  z.object({ asked: z.literal(false) }),
  MailTask.extend({ asked: z.literal(true) }),
])
export type MailAsked = z.infer<typeof MailAsked>
export const MailAnswered = z.object({ mailbox: z.string(), task: MailAsked })
export const MailCheckResult = z.object({ added: z.number() })
export const MailCheckFailure = z.object({ runId: z.string(), message: z.string() })

/** What an assistant says about each mailbox it can read. Null when it cannot tell the address. */
export const MailboxAnswer = z.object({
  mailboxes: z.array(z.object({ address: z.email().max(254).nullable() })).max(20),
})
export const MailboxLookup = z.object({ provider: z.string() })
/** Hashes of the addresses, and how many mailboxes have none that is known. */
export const MailboxesFound = z.object({
  mailboxes: z.array(z.string()),
  unnamed: z.number().int().nonnegative(),
})
export type MailboxesFound = z.infer<typeof MailboxesFound>
export const MailboxTask = z.object({ taskId: z.string(), provider: z.string() })
export const MailboxesAsked = z.discriminatedUnion('asked', [
  z.object({ asked: z.literal(false), found: MailboxesFound }),
  MailboxTask.extend({ asked: z.literal(true) }),
])
export type MailboxesAsked = z.infer<typeof MailboxesAsked>
export const MailboxListInput = z.object({})
export const MailboxList = z.object({
  /** The assistant that was or will be asked. */
  assistant: z.string().nullable(),
  /** `none` is a lookup that nobody asked for yet. */
  state: z.enum(['none', 'looking', 'found', 'failed']),
  mailboxes: z.array(z.string()),
  /** Mailboxes it can read whose address it could not tell. */
  unnamed: z.number(),
  problem: ErrorCode.nullable(),
})
export type MailboxList = z.infer<typeof MailboxList>
