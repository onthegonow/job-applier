import { z } from 'zod'
import { JobId } from '../schemas/applications/application-cli.schemas.js'
import { PauseOutput } from '../schemas/app/app.schemas.js'
import { RequestStatus } from './activity.js'
import { FeedView } from './inbox.schemas.js'

export const ActionKind = z.enum([
  'sendUncertain',
  'fillInterrupted',
  'approval',
  'approvalOutdated',
  'submit',
  'nextPage',
  'answers',
  'browserBlocked',
  'downloadBlocked',
  'reviewBlocked',
  'outreachDraft',
  'outreachBlocked',
  'outreachReply',
  'interviewReply',
  'interviewReplyUncertain',
  'interviewPrep',
  'resumeReview',
  'resumeDraft',
  'letterDraft',
  'offer',
  'mail',
  'letterPdf',
  'assistantInstall',
  'assistantChoose',
  'assistantCheck',
  'assistantFix',
  'assistantThread',
  'browserTools',
  'mailTools',
  'browserSignIn',
  'browserCheck',
  'browserStart',
  'browserNone',
  'mailCheck',
  'firstSearch',
  'connectMail',
  'peersReady',
  'peersBlocked',
  'jobSearch',
])
export const ActionRoute = z.enum([
  '/app',
  '/app/forms',
  '/app/outreach',
  '/app/interviews',
  '/app/resume',
  '/app/letters',
  '/app/workflows',
  '/app/peers',
  '/app/settings',
])
/** One thing that waits for the person. It holds no private text. */
export const ActionItem = z.object({
  /** The same for the same kind, job, subject and revision, however often the list is read. */
  key: z.string(),
  kind: ActionKind,
  jobId: JobId.nullable(),
  urgency: z.enum(['high', 'medium', 'low']),
  /** Epoch milliseconds. */
  deadline: z.number().int().nullable(),
  /** What stops until the person acts: this job's next step, or all work. */
  blocks: z.enum(['job', 'all']).nullable(),
  /** Something may or may not have gone out. Only the person can tell. */
  unknown: z.boolean(),
  route: ActionRoute,
  /** The item to land on, such as `lead:<id>`. */
  focus: z.string().nullable(),
  tab: z.literal('emails').nullable(),
  /** The message key for the sentence. The button's key adds `_open`. */
  message: z.templateLiteral(['action__', ActionKind]),
  count: z.number().int().optional(),
  /** The same sentence in English, for the main agent. */
  text: z.string(),
  /** The job's title and company. Null when the item is not about one job. */
  title: z.string().nullable(),
  company: z.string().nullable(),
  /**
   * For the main agent, in plain words: what is wrong with an assistant and what to do, as Settings
   * says it, what a first step after setup is, or how to renew a prepared application.
   */
  reason: z.string().optional(),
  /** Epoch milliseconds. */
  firstSeen: z.number().int(),
})
export const WorkKind = z.enum([
  'capture',
  'fill',
  'lead',
  'review',
  'generation',
  'company',
  'outreach',
  'pdf',
  'mailCheck',
  'usageLimit',
  'jobSearch',
  'requirements',
])
/** One piece of work that is queued, running or waiting. It holds IDs and code names only. */
export const WorkItem = z.object({
  key: z.string(),
  kind: WorkKind,
  jobId: JobId.nullable(),
  /** `unknown` means its state could not be read. It never means that nothing is running. */
  state: z.enum(['queued', 'running', 'waiting', 'blocked', 'unknown']),
  route: ActionRoute,
  document: z.string().nullable(),
  /** What the workflow is doing now, in plain words. */
  step: z.string().nullable(),
  /** Parts done and in all. Null until the work has started and has parts to count. */
  progress: z.object({ done: z.number().int(), total: z.number().int() }).nullable(),
  /** Epoch milliseconds, when the work waits for a known time such as a usage limit's end. */
  until: z.number().nullable(),
  threadId: z.string().nullable(),
  /** A browser request's ID and its own status, as the request's screen reads it. */
  requestId: z.string().nullable(),
  request: RequestStatus.nullable(),
})
/** The parts of the feed that can fail alone. */
export const FeedPart = z.enum(['requests', 'activity', 'mail', 'updates', 'pause'])
export const ActionsInput = z.object({})
/** The tray's one feed: what waits for the person, what is working, and what finished. */
export const ActionList = z.object({
  items: z.array(ActionItem),
  working: z.array(WorkItem),
  /** All news and finished work recorded in the last 24 hours that the tray has not dismissed. */
  done: FeedView.shape.events,
  mail: FeedView.pick({ configured: true, lastCheck: true }),
  /** Null when it could not be read. */
  paused: PauseOutput.nullable(),
  /** Parts that could not be read this time. Their state is unknown, not idle. */
  unknown: z.array(FeedPart),
})
/** Nothing given reads the setting. An empty mailbox turns email checks off. */
export const MailSettingsInput = z.object({
  mailbox: z.union([z.string().trim().email().max(254), z.literal('')]).optional(),
  enabled: z.boolean().optional(),
})
export const MailSettings = z.object({ mailbox: z.string().nullable(), enabled: z.boolean() })
