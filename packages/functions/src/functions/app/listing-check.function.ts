import { ConflictError } from '#pikku/error'
import { pikkuSessionlessFunc, pikkuVoidFunc } from '#pikku/function'
import { releaseBrowser } from '../../job-applier/outreach-run.js'
import {
  checkListing as check,
  checksWork,
  confirmGone,
  dueListings,
  seeJobsPage,
} from '../../job-search/listing-check.js'
import {
  CheckListingInput,
  ChecksSettled,
  ChooseListingsInput,
  ChosenListings,
  ConfirmGoneInput,
  GoneConfirmed,
  JobsPageSeen,
  ListingChecked,
  SeeJobsPageInput,
  SettleChecksInput,
} from '../../job-search/listing-check.schemas.js'
import { previewMode, refuseInPreview } from '../../lib/preview.js'
import { nextRun } from '../../lib/start-once.js'
import { automationRefusal } from '../../providers/settings.js'
import { browserChoice } from '../../services/background-browser.js'

export const checkListingsToday = pikkuVoidFunc({
  description:
    'Once a day, look whether older jobs in the list can still be applied to. Only in Job Applier’s own browser, and only while it is signed in.',
  func: async ({ kysely, workflowService }, _data, { rpc }) => {
    if (!workflowService || previewMode() || automationRefusal()) return
    const { use, linkedin } = await browserChoice(kysely)
    if (use !== 'background' || linkedin !== 'signed_in') return
    if (!(await dueListings(kysely)).length) return
    const next = await nextRun({ kysely, workflowService }, checksWork())
    if (!next.start) return
    try {
      await rpc.startWorkflow('checkListings', {}, next.start)
    } catch (error) {
      if (!(await workflowService.getRun(next.runId))) throw error
    }
  },
})

// The steps of `listing-check.workflow.ts`. The browser itself is taken with outreach's own step.

export const chooseListings = pikkuSessionlessFunc({
  description: 'Choose the jobs whose postings are looked at today.',
  auth: false,
  readonly: true,
  input: ChooseListingsInput,
  output: ChosenListings,
  func: async ({ kysely }) => ({ jobs: await dueListings(kysely) }),
})

export const checkListing = pikkuSessionlessFunc({
  description:
    'Look for one saved posting on its page. A job the person never acted on moves to the archive when it is closed. Any other is only marked.',
  auth: false,
  input: CheckListingInput,
  output: ListingChecked,
  func: async ({ kysely, backgroundBrowser }, input, { workflowStep }) => {
    if (!workflowStep) throw new ConflictError('This runs only as a workflow step')
    refuseInPreview()
    return check({ kysely, backgroundBrowser }, input)
  },
})

export const confirmGonePostings = pikkuSessionlessFunc({
  description:
    'Count the postings that were not on their pages as gone, once LinkedIn is known to work.',
  auth: false,
  input: ConfirmGoneInput,
  output: GoneConfirmed,
  func: async ({ kysely }, input, { workflowStep }) => {
    if (!workflowStep) throw new ConflictError('This runs only as a workflow step')
    refuseInPreview()
    return confirmGone(kysely, input)
  },
})

export const lookAtJobsPage = pikkuSessionlessFunc({
  description: 'See whether LinkedIn shows its own jobs page.',
  auth: false,
  input: SeeJobsPageInput,
  output: JobsPageSeen,
  func: async ({ kysely, backgroundBrowser }, { runId }, { workflowStep }) => {
    if (!workflowStep) throw new ConflictError('This runs only as a workflow step')
    refuseInPreview()
    return seeJobsPage({ kysely, backgroundBrowser }, runId)
  },
})

export const settleListingChecks = pikkuSessionlessFunc({
  description: 'Close the tab and give the browser back.',
  auth: false,
  input: SettleChecksInput,
  output: ChecksSettled,
  func: async ({ kysely, backgroundBrowser }, { runId }, { workflowStep }) => {
    if (!workflowStep) throw new ConflictError('This runs only as a workflow step')
    await backgroundBrowser.close(runId)
    await releaseBrowser(kysely, runId)
    return { closed: true }
  },
})
