import { pikkuSessionlessFunc, pikkuVoidFunc } from '#pikku/function'
import { refuseInPreview } from '../../lib/preview.js'
import { nextRun } from '../../lib/start-once.js'
import { automationRefusal, requireAutomation } from '../../providers/settings.js'
import { FeedInput, FeedView } from '../../job-applier/inbox.schemas.js'
import { feed, collectOutcomes, publishReplies } from '../../job-applier/inbox.js'
import { settings } from '../../refresh/settings.js'
import { UnknownForm } from '../../mail/gmail-message.js'
import {
  askAboutMail,
  checkpoint,
  mailboxKey,
  openCheck,
  recordFailure,
  sameMailboxAs,
  saveDecisions,
} from '../../mail/mail-scan.js'
import {
  MailAnswered,
  MailAsked,
  MailCheck,
  MailCheckFailure,
  MailCheckInput,
  MailCheckResult,
  MailTurn,
} from '../../mail/mail.schemas.js'
import { checkDue } from '../../mail/windows.js'

// One check of a mailbox at a time. The next starts only when the last has ended.
const mailCheck = (mailbox: string) =>
  ({
    workflow: 'reviewApplicationInbox',
    key: 'inbox:' + mailboxKey(mailbox),
    again: 'when-finished',
  }) as const

export const scanApplicationMail = pikkuSessionlessFunc({
  description: 'Fix how far this check goes and how many turns it may take.',
  input: MailCheckInput,
  output: MailCheck,
  func: async ({ kysely }, { manual }) => {
    const { mailbox, enabled } = settings()
    if (!mailbox || (!manual && !enabled)) return { mailbox: '', until: 0, turns: [] }
    requireAutomation()
    return openCheck(kysely, mailbox)
  },
})
export const attributeMail = pikkuSessionlessFunc({
  description:
    'Give the oldest unread mail to the assistant, which decides what each message is about.',
  input: MailTurn,
  output: MailAsked,
  func: async ({ kysely, logger }, { mailbox, until }, { workflowStep }) => {
    requireAutomation()
    const address = sameMailboxAs(mailbox, settings().mailbox)
    return askAboutMail(kysely, address, until, workflowStep!).catch((error) => {
      // Names and types only. Nothing from a message is in it.
      if (error instanceof UnknownForm) logger.warn('Unknown Gmail answer: ' + error.structure)
      throw error
    })
  },
})
export const saveInboxEvents = pikkuSessionlessFunc({
  description: 'Check the decisions, then save mail, statuses and the checkpoint together.',
  input: MailAnswered,
  output: MailCheckResult,
  func: async ({ kysely, logger }, { mailbox, task }, { rpc }) => {
    if (!task.asked) return { added: 0 }
    const saved = await saveDecisions(kysely, sameMailboxAs(mailbox, settings().mailbox), task)
    // The mail is saved by now. A reply that cannot start here is started by the next poll.
    await rpc
      .invoke('startInterviewReplies', {})
      .catch((error) => logger.warn('An interview reply did not start.', error))
    return saved
  },
})
export const recordFailedMailCheck = pikkuSessionlessFunc({
  description: 'Show why a mail check stopped and delete the text of its tasks.',
  input: MailCheckFailure,
  output: MailCheckFailure,
  func: async ({ kysely }, failure) => {
    await recordFailure(kysely, settings().mailbox, failure)
    return failure
  },
})
export const pollInbox = pikkuVoidFunc({
  description: 'Start a mail check when one is due, or finish one that ran out of turns.',
  func: async ({ kysely, workflowService, logger }, _, { rpc }) => {
    const { mailbox, enabled, scanIntervalHours: hours } = settings()
    if (!mailbox || automationRefusal()) return
    // Also for mail the person filed by hand, and for a reply saved just before the app stopped.
    await rpc
      .invoke('startInterviewReplies', {})
      .catch((error) => logger.warn('An interview reply did not start.', error))
    const due = checkDue(await checkpoint(kysely, mailbox), { enabled, hours }, Date.now())
    if (!due) return
    const { runId, start } = await nextRun({ kysely, workflowService }, mailCheck(mailbox))
    try {
      const manual = due === 'continue'
      if (start) await rpc.startWorkflow('reviewApplicationInbox', { manual }, start)
    } catch (error) {
      if (!(await workflowService?.getRun(runId))) throw error
    }
  },
})
export const readAgentUpdates = pikkuSessionlessFunc({
  mcp: true,
  description:
    'Read or acknowledge application events for one local subscriber, or check mail now.',
  auth: false,
  input: FeedInput,
  output: FeedView,
  func: async ({ kysely, workflowService }, input, { rpc }) => {
    // Copied events belong to the live app. Only the app's own tray may read them here.
    if (input.session !== 'activity-tray') refuseInPreview()
    const config = settings()
    const { mailbox } = config
    if (!mailbox) return feed(kysely, input, config)
    const { runId, start } = await nextRun({ kysely, workflowService }, mailCheck(mailbox))
    if (input.check) {
      requireAutomation()
      try {
        // A second click joins the check that is running.
        if (start) await rpc.startWorkflow('reviewApplicationInbox', { manual: true }, start)
      } catch (error) {
        if (!(await workflowService?.getRun(runId))) throw error
      }
    }
    return feed(kysely, input, config, !start || !!input.check)
  },
})

export const pollOutcomes = pikkuVoidFunc({
  description: 'Publish terminal workflow changes to subscribed local sessions.',
  func: async ({ kysely, workflowRunService }) => {
    await publishReplies(kysely)
    if (workflowRunService) await collectOutcomes(kysely, workflowRunService)
  },
})
