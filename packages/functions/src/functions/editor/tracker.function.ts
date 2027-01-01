import { addJob as saveJob } from '../../job-applier/add-job.js'
import { AddJobInput, AddJobOutput } from '../../job-applier/scout.schemas.js'
import { readSubmission } from '../../job-applier/submission.js'
import { earlierVersion } from '../../submissions/review.js'
import { EarlierVersionInput, EarlierVersionText } from '../../submissions/review.schemas.js'
import { focusApplicationTab } from '../../job-applier/storage.js'
import { requestRun } from '../../job-applier/codex-queue.js'
import { updateTotals } from '../../job-applier/search-priorities.js'
import { isScoring } from '../../job-applier/job-scores.js'
import { choicesWork } from '../../scoring/readings.js'
import { trackerActivity } from '../../job-applier/activity.js'
import { letterPdfStates, savedLetterPdf } from '../../job-applier/letter-pdf.js'
import { researchOnce } from '../../job-applier/company-start.js'
import { requireAutomation } from '../../providers/settings.js'
import { nextRun } from '../../lib/start-once.js'
import { pikkuSessionlessFunc } from '#pikku/function'
import {
  TrackerInput,
  TrackerArchiveInput,
  TrackerArchiveResult,
  SubmissionView,
  FocusApplicationInput,
  FocusApplicationResult,
  TrackerChange,
  TrackerData,
  TrackerRow,
  BrowserWorkInput,
  BrowserWork,
} from '../../job-applier/tracker.schemas.js'
import {
  archiveTrackerJobs,
  readTracker,
  updateTracker,
  browserWork,
} from '../../job-applier/tracker.js'
import { jobBoards } from '../../job-search/job-boards.js'
import { JobBoardDirectory } from '../../job-search/job-boards.schemas.js'

export const readJobTracker = pikkuSessionlessFunc({
  mcp: true,
  description:
    'Load all local postings for deduplication, including hidden rows, progress and browser requests.',
  auth: false,
  readonly: true,
  input: TrackerInput,
  output: TrackerData,
  func: async ({ kysely, catalogSheets, workflowRunService, logger }) => {
    const data = await readTracker(kysely, catalogSheets)
    const jobs = await letterPdfStates(data.jobs, workflowRunService, logger)
    const [activity, scoring] = await Promise.all([
      trackerActivity(kysely, jobs, workflowRunService),
      isScoring(workflowRunService, [choicesWork.workflow, 'readChoice']),
    ])
    return { ...data, jobs, activity, scoring }
  },
})
export const addJob = pikkuSessionlessFunc({
  mcp: true,
  description:
    'Add a job to the tracker from what the person tells you in the chat: title, company and the posting’s text, with its location and link if they gave them. Use it when they describe a job or paste a posting, not for a listing you can open and save in the browser. Look in readJobTracker first: for a job that is tracked without its posting, give its title, company and `url` from there. The same details again never make a second job. Set `coverLetter` only when the person asks for a cover letter for it: `coverLetter` in the answer says whether one is permitted, which a posting saved from its page still needs the form for. Then call forkResume with the `jobId`.',
  auth: false,
  input: AddJobInput,
  output: AddJobOutput,
  func: async ({ kysely, logger }, input, { rpc }) => {
    const added = await saveJob(kysely, input)
    // Scores the new job. The launch and hourly checks start this too.
    if (added.posting === 'saved')
      await rpc
        .startWorkflow('reconcileApplications', {})
        .catch((error: unknown) => logger.warn('The new job is scored at the next check.', error))
    return added
  },
})
export const setTrackerArchive = pikkuSessionlessFunc({
  mcp: true,
  description:
    'Archive opportunities with the person’s reason, or restore them. Nothing is deleted, and the job search does not add them again. Ask for the reason when they gave none.',
  auth: false,
  input: TrackerArchiveInput,
  output: TrackerArchiveResult,
  func: async ({ kysely }, data, { rpc }) => {
    const saved = await archiveTrackerJobs(kysely, data)
    // What is not a fit teaches too, once a second job agrees.
    if (data.reason === 'not_a_fit' && saved.changed) await rpc.invoke('learnFromChoicesSoon')
    return saved
  },
})
export const focusApplication = pikkuSessionlessFunc({
  description: 'Bring the unique matching application tab to the front without reloading it.',
  auth: false,
  input: FocusApplicationInput,
  output: FocusApplicationResult,
  func: async ({ kysely, catalogSheets, backgroundBrowser }, { jobId }) => {
    const job = (await readTracker(kysely, catalogSheets)).jobs.find((j) => j.id === jobId)
    if (!job || job.applied) return { focused: false }
    // A form that Job Applier's own browser holds is shown there, whichever browser is in use now.
    const own = await backgroundBrowser.showForm(job.application).catch(() => false)
    return { focused: own || (await focusApplicationTab(job.application)) }
  },
})
export const changeJobTracker = pikkuSessionlessFunc({
  mcp: true,
  description:
    'Record a versioned change to a job, such as its star, its status or the track the person moves it to, or queue an explicit browser request.',
  auth: false,
  input: TrackerChange,
  output: TrackerRow,
  func: async ({ kysely, catalogSheets, logger, workflowService }, data, { rpc }) => {
    if (data.request) requireAutomation()
    const { ticket, action, letterChecked, ...row } = await updateTracker(
      kysely,
      catalogSheets,
      data,
      undefined,
      false,
      workflowService,
    )
    // A job that the person moved is judged by the goal of its new track.
    if (data.patch?.trackChoice !== undefined) {
      await kysely.transaction().execute((tx) => updateTotals(tx, 'moved'))
      await rpc.invoke('scoreAfterChanges')
    }
    // What they say yes to teaches how the other jobs score.
    if (data.patch?.selected || data.patch?.status === 'Applied')
      await rpc.invoke('learnFromChoicesSoon')
    // Ticking the résumé or the letter, or applying with them, approves every line in them.
    const done = data.patch?.completed
    if (done?.includes('resume') || done?.includes('letter') || data.patch?.status === 'Applied')
      await rpc.invoke('keepLinesSoon', { jobId: row.id })
    if (letterChecked) {
      for (const pdf of await savedLetterPdf({ kysely, catalogSheets, logger }, row.id)) {
        try {
          const next = await nextRun({ kysely, workflowService }, pdf)
          if (next.start)
            await rpc
              .startWorkflow('refreshLetterPdf', pdf.input, next.start)
              .catch(async (error) => {
                if (!(await workflowService?.getRun(next.runId))) throw error
              })
        } catch (error) {
          logger.warn('Cover letter PDF did not start.', error)
        }
      }
    }
    if (action)
      try {
        const { start } = await nextRun({ kysely, workflowService }, requestRun(action))
        if (start) await rpc.startWorkflow('dispatchCodex', action, start)
      } catch {
        logger.warn('The request is saved and will start on the next check.')
      }
    if (ticket) {
      try {
        const next = await nextRun({ kysely, workflowService }, researchOnce(ticket))
        if (next.start)
          await rpc.startWorkflow('researchCompany', ticket, next.start).catch(async (error) => {
            if (!(await workflowService?.getRun(next.runId))) throw error
          })
      } catch (error) {
        logger.warn('Company research will start with the next indexing run.', error)
      }
    }
    return row
  },
})
export const getBrowserRequest = pikkuSessionlessFunc({
  description: 'Verify the exact form and revisions before a requested browser fill.',
  tags: ['outbound'],
  auth: false,
  readonly: true,
  input: BrowserWorkInput,
  output: BrowserWork,
  func: async ({ kysely, catalogSheets }, data) => browserWork(kysely, catalogSheets, data),
})

export const getJobBoards = pikkuSessionlessFunc({
  description: 'Read the directory of job boards that ships with the app.',
  auth: false,
  readonly: true,
  input: TrackerInput,
  output: JobBoardDirectory,
  func: async () => ({ boards: jobBoards }),
})

export const readSubmittedApplication = pikkuSessionlessFunc({
  description:
    'Read the application saved when the applicant confirmed submission, with its requirements, comments and earlier versions.',
  auth: false,
  readonly: true,
  input: FocusApplicationInput,
  output: SubmissionView,
  func: async ({ kysely, catalogSheets, workflowService }, { jobId }) =>
    readSubmission({ kysely, catalogSheets, workflowService }, jobId),
})
export const readEarlierVersion = pikkuSessionlessFunc({
  description: 'Read one earlier version of a job’s résumé or cover letter, as it was replaced.',
  auth: false,
  readonly: true,
  input: EarlierVersionInput,
  output: EarlierVersionText,
  func: async (_, input) => ({ content: earlierVersion(input) }),
})
