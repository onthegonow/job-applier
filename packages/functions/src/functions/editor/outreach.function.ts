import { ConflictError } from '#pikku/error'
import { publishReplies } from '../../job-applier/inbox.js'
import { pikkuSessionlessFunc, pikkuVoidFunc } from '#pikku/function'
import { refuseInPreview } from '../../lib/preview.js'
import { automationRefusal, requireAutomation } from '../../providers/settings.js'
import { outreachApprovalSeconds } from '../../lib/outreach-approval.js'
import { nextRun } from '../../lib/start-once.js'
import {
  OutreachCaps,
  OutreachInput,
  OutreachToday,
  OutreachView,
  OutreachTicket,
  OutreachResult,
  OutreachRun,
  OutreachReady,
  OutreachChosen,
  OutreachMessages,
  OutreachSend,
  OutreachSendAnswer,
  OutreachSending,
  OutreachSent,
  OutreachSearch,
  OutreachSearchAnswer,
  OutreachSearching,
  OutreachSearched,
  OutreachCheck,
  OutreachCompaniesRead,
  OutreachChecking,
  OutreachCheckAnswer,
  OutreachDue,
  OutreachFailure,
  OutreachDraft,
  OutreachDraftAnswer,
  OutreachDrafted,
  OutreachDrafting,
} from '../../job-applier/outreach.schemas.js'
import { askCompanies, companiesDue, saveCompanies } from '../../job-applier/outreach-companies.js'
import { outreach, saveCaps, type Start } from '../../job-applier/outreach.js'
import { saveCheck, startCheck } from '../../job-applier/outreach-check.js'
import { draftsDue, saveDraft, startDraft } from '../../job-applier/outreach-draft.js'
import { sweepPhotos, withPhotoLinks } from '../../job-applier/outreach-photos.js'
import {
  approvalsSettled,
  checkRecipients,
  chooseMessages,
  dueReplyChecks,
  monitoringDue,
  releaseBrowser,
  reserveBrowser,
  saveSearch,
  saveSend,
  settleRun,
  startSearch,
  startSend,
  type TaskStep,
} from '../../job-applier/outreach-run.js'

const workflow = 'linkedinOutreach'
function stepOf(step?: TaskStep): TaskStep {
  if (!step) throw new ConflictError('This runs only as a workflow step')
  return step
}
// One check at a time. The next starts only when the last has ended.
const replyCheck = { workflow, key: 'outreach-replies', again: 'when-finished' } as const

export const manageOutreach = pikkuSessionlessFunc({
  mcp: true,
  description:
    'Read leads, save a revision or enqueue explicit outreach approvals. With `edit`, set `drafted` when you wrote the text, so that it is kept as the draft beside what the person makes of it. When the person says in chat or on a call why they changed a message, save that with `reason`, in their own words and also after it was sent: the next note to a similar person depends on it. Never ask for a reason and never make one up.',
  auth: false,
  input: OutreachInput,
  output: OutreachView,
  func: async (
    { kysely, catalogSheets, workflowService, variables, content, logger },
    input,
    { rpc },
  ) => {
    const approvalSeconds = await outreachApprovalSeconds(variables)
    if (input.action === 'approve' || input.action === 'find') {
      refuseInPreview()
      requireAutomation()
    }
    const start: Start = async ({ input: ticket, key }) => {
      const next = await nextRun(
        { kysely, workflowService },
        { workflow, key, again: 'when-finished' },
      )
      if (next.start) {
        try {
          await rpc.startWorkflow('linkedinOutreach', ticket, next.start)
        } catch (error) {
          if (!(await workflowService?.getRun(next.runId))) throw error
        }
      }
      return { runId: next.runId, started: !!next.start }
    }
    const view = await outreach({ kysely, catalogSheets }, input, start, approvalSeconds)
    if (input.action === 'photo') await sweepPhotos({ content, kysely, logger })
    return { ...view, leads: await withPhotoLinks(content, view.leads) }
  },
})
export const outreachLimits = pikkuSessionlessFunc({
  description: "Read today's LinkedIn sends against the daily limits, or change the limits.",
  auth: false,
  input: OutreachCaps,
  output: OutreachToday,
  func: async ({ kysely }, caps) => saveCaps(kysely, caps),
})
export const checkOutreachApprovals = pikkuSessionlessFunc({
  description: 'Check that nobody has approved another message within the approval window.',
  input: OutreachRun,
  output: OutreachReady,
  func: async ({ kysely, variables }) => ({
    ready: await approvalsSettled(kysely, await outreachApprovalSeconds(variables)),
  }),
})
export const reserveOutreachBrowser = pikkuSessionlessFunc({
  description: 'Take the one LinkedIn browser session, unless another unfinished run has it.',
  input: OutreachRun,
  output: OutreachReady,
  func: async ({ kysely, workflowRunService }, { runId }) => {
    // Everything after this step uses the browser.
    requireAutomation()
    return { ready: await reserveBrowser(kysely, runId, workflowRunService) }
  },
})
export const chooseOutreachMessages = pikkuSessionlessFunc({
  description: 'Collect the approved messages that can no longer be cancelled.',
  input: OutreachRun,
  output: OutreachChosen,
  func: async ({ kysely, workflowRunService, variables }, { runId }) =>
    chooseMessages(kysely, runId, workflowRunService, await outreachApprovalSeconds(variables)),
})
export const checkOutreachRecipients = pikkuSessionlessFunc({
  description: 'Keep recipients of active, submitted applications whom nobody has contacted.',
  input: OutreachMessages,
  output: OutreachChosen,
  func: async ({ kysely, catalogSheets }, data) => checkRecipients({ kysely, catalogSheets }, data),
})
export const sendOutreachMessage = pikkuSessionlessFunc({
  description: 'Ask for one approved message or invitation to be sent. This is never repeated.',
  input: OutreachSend,
  output: OutreachSending,
  func: async ({ kysely, catalogSheets, backgroundBrowser }, data, { workflowStep }) =>
    startSend({ kysely, catalogSheets, backgroundBrowser }, data, stepOf(workflowStep)),
})
export const saveOutreachSend = pikkuSessionlessFunc({
  description: 'Settle one message: sent if that was confirmed, otherwise uncertain or blocked.',
  input: OutreachSendAnswer,
  output: OutreachSent,
  func: async ({ kysely }, data) => saveSend(kysely, data),
})
export const findOutreachReplyChecks = pikkuSessionlessFunc({
  description: 'Say whether it is time to look at LinkedIn, and which searches lost their run.',
  output: OutreachDue,
  func: async ({ kysely, catalogSheets }) => dueReplyChecks({ kysely, catalogSheets }),
})
export const searchOutreachLeads = pikkuSessionlessFunc({
  description: 'Read LinkedIn for people to write to on one application, without sending.',
  input: OutreachSearch,
  output: OutreachSearching,
  func: async (
    { kysely, catalogSheets, backgroundBrowser, content, logger },
    data,
    { workflowStep },
  ) =>
    startSearch(
      { kysely, catalogSheets, backgroundBrowser, content, logger },
      data,
      stepOf(workflowStep),
    ),
})
export const saveOutreachSearch = pikkuSessionlessFunc({
  description: 'Keep the people that a search found.',
  input: OutreachSearchAnswer,
  output: OutreachSearched,
  func: async ({ kysely, content, logger }, data) => saveSearch(kysely, data, content, logger),
})
export const checkLinkedIn = pikkuSessionlessFunc({
  description:
    'Read LinkedIn once for all active applications: what was sent by hand, who accepted, who answered.',
  input: OutreachCheck,
  output: OutreachChecking,
  func: async ({ kysely, catalogSheets, backgroundBrowser }, data, { workflowStep }) =>
    startCheck({ kysely, catalogSheets, backgroundBrowser }, data, stepOf(workflowStep)),
})
export const saveLinkedInCheck = pikkuSessionlessFunc({
  description: 'Mark messages that were sent by hand, accepted requests and replies.',
  input: OutreachCheckAnswer,
  output: OutreachSearched,
  func: async ({ kysely, catalogSheets }, data) => saveCheck({ kysely, catalogSheets }, data),
})
export const askOutreachCompanies = pikkuSessionlessFunc({
  description:
    'Ask where the people found for one application work, from their titles and the posting.',
  input: OutreachDraft,
  output: OutreachDrafting,
  func: async ({ kysely }, data, { workflowStep }) =>
    askCompanies(kysely, data, stepOf(workflowStep)),
})
export const saveOutreachCompanies = pikkuSessionlessFunc({
  description:
    'Keep the company of each person, and that it belongs to the employer only with its source.',
  input: OutreachDraftAnswer,
  output: OutreachCompaniesRead,
  func: async ({ kysely }, data) => saveCompanies(kysely, data),
})
export const draftOutreachNotes = pikkuSessionlessFunc({
  description:
    'Ask for a draft for each person found, from the messages the person approved before.',
  input: OutreachDraft,
  output: OutreachDrafting,
  func: async ({ kysely }, data, { workflowStep }) =>
    startDraft(kysely, data, stepOf(workflowStep)),
})
export const saveOutreachDrafts = pikkuSessionlessFunc({
  description: 'Put each draft where the person has not written anything themselves.',
  input: OutreachDraftAnswer,
  output: OutreachDrafted,
  func: async ({ kysely }, data) => saveDraft(kysely, data),
})
// Runs after each outreach run and at launch, so somebody a crash left without a draft gets one. It
// also has it read, once, where people found before that was kept work.
export const draftOutreachSoon = pikkuVoidFunc({
  description: 'Have a draft written for each person found who has none.',
  func: async ({ kysely, workflowService, logger }, _data, { rpc }) => {
    try {
      if (!workflowService || automationRefusal()) return
      const due = [...(await draftsDue(kysely)).jobIds, ...(await companiesDue(kysely))]
      for (const jobId of new Set(due)) {
        const work = {
          workflow: 'writeOutreachDrafts',
          key: jobId,
          again: 'when-finished',
        } as const
        const next = await nextRun({ kysely, workflowService }, work)
        if (next.start)
          await rpc
            .startWorkflow('writeOutreachDrafts', { jobId }, next.start)
            .catch(async (error) => {
              if (!(await workflowService.getRun(next.runId))) throw error
            })
      }
    } catch (error) {
      logger.warn('Drafts are written after the next look at LinkedIn.', error)
    }
  },
})
export const finishOutreach = pikkuSessionlessFunc({
  description: 'Publish new replies and give the browser back.',
  input: OutreachRun,
  output: OutreachReady,
  func: async ({ kysely, content, logger }, { runId }, { rpc }) => {
    await publishReplies(kysely)
    await releaseBrowser(kysely, runId)
    await sweepPhotos({ content, kysely, logger })
    // What was approved or found sent in this run is taken in, and whoever was found gets a draft.
    await rpc.invoke('sortMessagesSoon')
    await rpc.invoke('draftOutreachSoon')
    return { ready: true }
  },
})
export const settleInterruptedOutreach = pikkuSessionlessFunc({
  description: 'Mark messages that may have been sent as uncertain and give the browser back.',
  input: OutreachFailure,
  output: OutreachReady,
  func: async ({ kysely, content, logger }, data, { rpc }) => {
    await settleRun(kysely, data)
    await sweepPhotos({ content, kysely, logger })
    // A note that the run took up is approved, whatever became of it.
    await rpc.invoke('sortMessagesSoon')
    return { ready: true }
  },
})
/**
 * It only starts the workflow, and only when something is due: replies at the interval in Settings,
 * or messages and searches whose run was killed. Runs that began before outreach had its own steps
 * still call this by name, so keep the name. Pikku drops a function nothing refers to.
 */
export const runOutreachBatch = pikkuSessionlessFunc({
  description: 'Start a check when replies are due or an ended run left work open.',
  input: OutreachTicket,
  output: OutreachResult,
  func: async ({ kysely, catalogSheets, workflowService, workflowRunService }, _data, { rpc }) => {
    const services = { kysely, catalogSheets }
    if (automationRefusal() || !(await monitoringDue(services, workflowRunService)))
      return { processed: false }
    const next = await nextRun({ kysely, workflowService }, replyCheck)
    if (next.start) {
      try {
        await rpc.startWorkflow('linkedinOutreach', { mode: 'recover' }, next.start)
      } catch (error) {
        if (!(await workflowService?.getRun(next.runId))) throw error
      }
    }
    return { processed: true }
  },
})
export const monitorOutreach = pikkuVoidFunc({
  description: 'Run the scheduled outreach check.',
  func: async (_services, _data, { rpc }) => {
    await rpc.invoke('runOutreachBatch', { mode: 'recover' })
  },
})
