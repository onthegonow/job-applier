import { z } from 'zod'
import { JobId } from '../schemas/applications/application-cli.schemas.js'
import { StartedTextTask } from '../schemas/assistant/text-task.schemas.js'
export const invitationLimit = 300
export const OutreachInput = z.object({
  jobId: JobId,
  // `wentOut` and `didNot` are the person's answer about a send whose outcome is unknown.
  // `reason` keeps why the person changed a message, also once it was sent. It needs no revision.
  action: z.enum([
    'read',
    'find',
    'edit',
    'approve',
    'cancel',
    'photo',
    'wentOut',
    'didNot',
    'reason',
  ]),
  id: z.string().optional(),
  revision: z.string().optional(),
  text: z.string().max(6000).optional(),
  /** With `edit`, when an assistant wrote the text. It is then kept as the draft. */
  drafted: z.boolean().optional(),
  /** With `reason`: the person's own words, in one line. Empty takes it away. */
  reason: z.string().max(500).optional(),
})
/** Where a contact works, apart from the employer of the job. */
export const ContactCompany = z.object({
  /** As their title gives it. '' when they name none, and left out until it was read. */
  company: z.string().optional(),
  /**
   * `same` is the employer itself. `part` belongs to the employer, which a source says: a contact
   * who leads such a company is a contact for this job. `unknown` says nothing against anybody.
   */
  relation: z.enum(['same', 'part', 'unknown']).optional(),
  source: z
    .object({
      from: z.enum(['posting', 'record', 'titles', 'profile', 'website']),
      /** The words that say it, or for `titles` the people who all give this company. */
      quote: z.string(),
    })
    .optional(),
})
export const OutreachLead = ContactCompany.extend({
  id: z.string(),
  name: z.string(),
  /** Their full title as it stands on LinkedIn. */
  role: z.string(),
  /** Their company in the app, when it is not the employer itself. */
  companyId: z.string().optional(),
  mailUpdate: z.string().optional(),
  mutuals: z.number().nullable(),
  mutualProfiles: z
    .array(z.object({ id: z.string(), name: z.string(), photo: z.string().optional() }))
    .optional(),
  connection: z.enum(['connected', 'none', 'pending']),
  state: z.enum(['draft', 'queued', 'sending', 'sent', 'replied', 'uncertain', 'blocked']),
  revision: z.string(),
  text: z.string(),
  reply: z.string().optional(),
  replyDetectedAt: z.number().optional(),
  photo: z.string().optional(),
  context: z.string().optional(),
  sentAtApproximate: z.boolean().optional(),
  sentAt: z.number().optional(),
  claimedAt: z.number().optional(),
  thread: z.string().optional(),
  duplicate: z.boolean().optional(),
  invite: z.boolean().optional(),
  verifiedRevision: z.string().optional(),
  /** What LinkedIn shows about their work, for the one who writes the draft. */
  about: z.string().optional(),
  /** The assistant's draft as it was, and the approved message it was made from. */
  draft: z.string().optional(),
  draftFrom: z.number().optional(),
  /** Why the person changed the message, in their own words. */
  reason: z.string().optional(),
  /** That message for the page: one approval of it, whom it went to, and whether it is unchanged. */
  from: z.object({ approvalId: z.number(), name: z.string(), same: z.boolean() }).optional(),
  /** Why the assistant did not send it, in its own words. */
  stopped: z.string().optional(),
})
const cap = z.number().int().min(0).max(100)
const DayCount = z.object({ sent: z.number(), cap })
/** Today's sends against the person's limits, for the local day. */
export const OutreachToday = z.object({ invitations: DayCount, messages: DayCount })
export const OutreachCaps = z.object({ invitations: cap.optional(), messages: cap.optional() })
export const OutreachView = z.object({
  leads: z.array(OutreachLead),
  today: OutreachToday,
  busy: z.boolean(),
  invitationLimit: z.number(),
  deadline: z.number(),
  checked: z.number().optional(),
  error: z.string().optional(),
})
// Unfinished runs from before an update carry no jobId or approvalSeconds.
export const OutreachTicket = z.object({
  mode: z.enum(['find', 'send', 'recover']),
  jobId: JobId.optional(),
  approvalSeconds: z.number().int().positive().optional(),
})
// Step inputs stay in Pikku's history, so they name leads and never hold message text.
export const OutreachRun = z.object({ runId: z.string() })
export const OutreachReady = z.object({ ready: z.boolean() })
export const OutreachMessage = z.object({ jobId: JobId, id: z.string(), revision: z.string() })
export const OutreachChosen = z.object({ messages: z.array(OutreachMessage) })
export const OutreachMessages = OutreachRun.extend(OutreachChosen.shape)
/**
 * Set by a workflow that waits for the assistant's answer. Runs saved before outreach did that
 * leave it out, so their work goes to the next run.
 */
const waits = z.literal(true).optional()
const task = StartedTextTask.nullable()
export const OutreachSend = OutreachRun.extend(OutreachMessage.shape).extend({ waits })
/** No task means there is nothing to wait for. */
export const OutreachSending = z.object({ state: OutreachLead.shape.state, task })
export const OutreachSendAnswer = OutreachRun.extend(OutreachMessage.shape).extend({
  task: StartedTextTask,
})
export const OutreachSent = z.object({ state: OutreachLead.shape.state })
export const OutreachSearch = OutreachRun.extend({
  jobId: JobId,
  search: z.literal('find'),
  waits,
})
export const OutreachSearching = z.object({ checked: z.boolean(), task })
export const OutreachSearchAnswer = OutreachRun.extend({ jobId: JobId, task: StartedTextTask })
export const OutreachSearched = z.object({ checked: z.boolean() })
/** Applications whose search lost its run, and whether it is time to look at LinkedIn. */
export const OutreachDue = z.object({ jobIds: z.array(JobId), check: z.boolean() })
/** Applications with people who have no draft yet. */
export const OutreachJob = z.object({ jobId: JobId })
export const OutreachDraft = OutreachRun.extend({ jobId: JobId })
export const OutreachDrafting = z.object({ task })
export const OutreachDraftAnswer = OutreachJob.extend({ task: StartedTextTask })
export const OutreachDrafted = z.object({ drafted: z.number() })
export const OutreachCompaniesRead = z.object({ read: z.number() })
export const OutreachCheck = OutreachRun
export const OutreachChecking = z.object({ task })
export const OutreachCheckAnswer = OutreachRun.extend({ task: StartedTextTask })
export const OutreachFailure = OutreachRun.extend({ reason: z.string() })
/** What the worker reports before it types, before it sends and once the message is out. */
export const OutreachCheckpoint = z.object({
  revision: z.string().uuid(),
  account: z.string(),
  profile: z.string(),
  action: z.enum(['claim', 'verify', 'sent']),
  observedText: z.string().optional(),
  entry: z.enum(['more-connect', 'header-connect', 'first-degree-chat']),
  relationship: z.enum(['first', 'second', 'third', 'pending', 'unknown']),
  surface: z.enum(['invitation-note', 'direct-chat', 'pending-invitation', 'sent-chat', 'other']),
  thread: z.string().optional(),
})
export const OutreachResult = z.object({ processed: z.boolean() })
