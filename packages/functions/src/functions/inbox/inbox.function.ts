import { pikkuSessionlessFunc, pikkuVoidFunc } from '#pikku/function'
import { refuseInPreview } from '../../lib/preview.js'
import { automationRefusal, requireAutomation } from '../../providers/settings.js'
import {
  InboxTrigger,
  InboxBatch,
  AttributedBatch,
  InboxResult,
  FeedInput,
  FeedView,
} from '../../job-applier/inbox.schemas.js'
import {
  settings,
  scanCutoff,
  begin,
  attribute,
  commitMail,
  runInboxWorker,
  expireInboxWorker,
  feed,
  collectOutcomes,
  publishReplies,
} from '../../job-applier/inbox.js'
import { scanMail } from '../../job-applier/mail-agent.js'

export const scanApplicationMail = pikkuSessionlessFunc({
  description: 'Wake a read-only agent for one leased mailbox window without loading jobs.',
  input: InboxTrigger,
  output: InboxBatch,
  func: async ({ kysely }, { manual }) => {
    const { mailbox, enabled, scanIntervalHours } = settings()
    if (!mailbox || (!manual && !enabled))
      return { id: '', mailbox: '', start: 0, end: 0, events: [] }
    // Before the window opens, so mail that arrives meanwhile is read later.
    requireAutomation()
    const window = await begin(kysely, mailbox, manual, Date.now(), scanIntervalHours)
    if (!window.id) return { ...window, events: [] }
    return runInboxWorker(kysely, { ...window, events: [] }, scanMail)
  },
})
export const attributeMail = pikkuSessionlessFunc({
  description: 'Match relevant messages to active applications and outreach contacts.',
  input: InboxBatch,
  output: AttributedBatch,
  func: async ({ kysely }, data) => attribute(kysely, data),
})
export const saveInboxEvents = pikkuSessionlessFunc({
  description:
    'Commit deduplicated events, status changes and the successful mailbox cursor together.',
  input: AttributedBatch,
  output: InboxResult,
  func: async ({ kysely }, data) => commitMail(kysely, data),
})
export const pollInbox = pikkuVoidFunc({
  description: 'Catch up after downtime and schedule mailbox scans at the configured interval.',
  func: async ({ kysely }, _, { rpc }) => {
    const { mailbox, enabled, scanIntervalHours } = settings()
    if (!mailbox || !enabled || automationRefusal()) return
    await expireInboxWorker(kysely, mailbox)
    const state = await kysely
      .selectFrom('jobApplierInbox')
      .selectAll()
      .where('mailbox', '=', mailbox)
      .executeTakeFirst()
    if (
      !state ||
      (state.leaseUntil <= Date.now() &&
        state.lastAttempt <= scanCutoff(Date.now(), scanIntervalHours))
    )
      await rpc.startWorkflow('reviewApplicationInbox', { manual: false })
  },
})
export const readAgentUpdates = pikkuSessionlessFunc({
  description:
    'Read or acknowledge application events for one local subscriber, or check mail now.',
  auth: false,
  input: FeedInput,
  output: FeedView,
  func: async ({ kysely }, input, { rpc }) => {
    // Copied events belong to the live app. Only the app's own tray may read them here.
    if (input.session !== 'activity-tray') refuseInPreview()
    if (input.check && settings().mailbox) {
      requireAutomation()
      await rpc.startWorkflow('reviewApplicationInbox', { manual: true })
    }
    return feed(kysely, input)
  },
})

export const pollOutcomes = pikkuVoidFunc({
  description: 'Publish terminal workflow changes to subscribed local sessions.',
  func: async ({ kysely, workflowRunService }) => {
    await publishReplies(kysely)
    if (workflowRunService) await collectOutcomes(kysely, workflowRunService)
  },
})
