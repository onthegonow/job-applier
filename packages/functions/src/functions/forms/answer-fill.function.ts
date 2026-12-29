import { ConflictError, ServiceUnavailableError } from '#pikku/error'
import { pikkuSessionlessFunc } from '#pikku/function'
import { fillWork, matchPrompt, newestFill } from '../../job-applier/answer-fill.js'
import { lookup } from '../../job-applier/codex-queue.js'
import { TurnRequest } from '../../job-applier/codex.schemas.js'
import {
  listSubmissionForms,
  savedAnswersFor,
  saveQuestionMatches,
} from '../../job-applier/forms.js'
import { editApplication } from '../../job-applier/submission.js'
import { previewMode, refuseInPreview } from '../../lib/preview.js'
import { nextRun } from '../../lib/start-once.js'
import { collectTask, startTask } from '../../providers/registry.js'
import { automationRefusal } from '../../providers/settings.js'
import { StartedTextTask } from '../../schemas/assistant/text-task.schemas.js'
import {
  AnswerFillInput,
  AnswerFillStarted,
  AnswerFillView,
  AnswerMatchInput,
  QuestionMatches,
  SavedAnswerCount,
  SavedAnswerMatch,
  SaveMatchesInput,
} from '../../schemas/forms/forms.schemas.js'

const noStorage = () => new ServiceUnavailableError('Workflow storage unavailable.')

export const startAnswerFill = pikkuSessionlessFunc({
  mcp: true,
  description:
    'Fill the captured application form of a job with answers the person gave before: approved ones first, then the top of their main résumé, then their own drafts for other jobs. It approves nothing, sends nothing and never replaces an answer they gave for this job. Use it for a form that was captured earlier, or after new answers were approved. A new capture does it by itself. Then read readAnswerFill until its state is no longer `running`, and tell the person how many fields wait for their yes and how many are still open.',
  auth: false,
  input: AnswerFillInput,
  output: AnswerFillStarted,
  func: async ({ kysely, catalogSheets, workflowService }, { jobId }, { rpc }) => {
    refuseInPreview()
    if (!workflowService) throw noStorage()
    if (!(await listSubmissionForms(catalogSheets, jobId)).length)
      throw new ConflictError('Capture the questions of this application first.')
    const next = await nextRun({ kysely, workflowService }, fillWork(jobId))
    let started = !!next.start
    if (next.start)
      try {
        await rpc.startWorkflow('fillSavedAnswers', { jobId }, next.start)
      } catch (error) {
        if (!(await workflowService.getRun(next.runId))) throw error
        started = false
      }
    return { started, ...(await rpc.invoke('readAnswerFill', { jobId })) }
  },
})

export const readAnswerFill = pikkuSessionlessFunc({
  mcp: true,
  description:
    'Read the newest run that filled a job’s form with earlier answers: its state, how many fields show an earlier answer that waits for the person’s yes, and how many no earlier answer fits. `failed` says that the assistant could not compare the questions that were left: the answers that were found stay. `run` is null when none ever ran.',
  auth: false,
  readonly: true,
  input: AnswerFillInput,
  output: AnswerFillView,
  func: async ({ catalogSheets, workflowRunService }, { jobId }) => {
    if (!workflowRunService) throw noStorage()
    const run = await newestFill(workflowRunService, jobId)
    if (!run) return { run }
    const { filled, open } = await savedAnswersFor(catalogSheets, jobId)
    return { run: { ...run, filled, open } }
  },
})

export const fillCapturedForm = pikkuSessionlessFunc({
  description: 'Start filling a form with earlier answers once its questions were captured.',
  auth: false,
  input: TurnRequest,
  func: async ({ kysely, workflowService, logger }, ticket, { rpc }) => {
    if (!workflowService || (await lookup(kysely, ticket))?.kind !== 'capture') return
    const { jobId, requestId } = ticket
    const next = await nextRun({ kysely, workflowService }, fillWork(jobId, requestId))
    if (!next.start) return
    try {
      await rpc.startWorkflow('fillSavedAnswers', { jobId }, next.start)
    } catch (error) {
      // The capture is saved, and that is what was asked for. The page can start this again.
      if (!(await workflowService.getRun(next.runId)))
        logger.warn('Saved answers were not compared with a new form.', error)
    }
  },
})

// The steps of `form-fill.workflow.ts`. They carry the job's ID and never an answer.

export const matchSavedAnswers = pikkuSessionlessFunc({
  description: 'Count the fields that earlier answers fill, and say whether to ask about the rest.',
  auth: false,
  input: AnswerFillInput,
  output: SavedAnswerMatch,
  func: async ({ catalogSheets }, { jobId }) => {
    const { filled, open, saved } = await savedAnswersFor(catalogSheets, jobId)
    const ask = open > 0 && saved.length > 0 && !previewMode() && !automationRefusal()
    return { filled, open, ask }
  },
})

export const startAnswerMatchTask = pikkuSessionlessFunc({
  description: 'Ask the assistant which saved questions the open fields repeat.',
  auth: false,
  input: AnswerMatchInput,
  output: StartedTextTask,
  func: async ({ kysely, catalogSheets }, { jobId, provider }, { workflowStep }) => {
    if (!workflowStep) throw new ConflictError('This runs only as a workflow step')
    return startTask(
      kysely,
      {
        // The same on every attempt of this step, so a restart finds the task it started.
        taskId: workflowStep.invocationId,
        runId: workflowStep.runId,
        capability: 'text',
        prompt: matchPrompt(await savedAnswersFor(catalogSheets, jobId)),
        schema: QuestionMatches,
        effort: 'medium',
        tools: [],
        deadlineMs: 15 * 60_000,
        signal: new AbortController().signal,
      },
      provider,
    )
  },
})

export const saveAnswerMatches = pikkuSessionlessFunc({
  description: 'Keep the saved questions that open fields repeat, where the rules allow it.',
  auth: false,
  input: SaveMatchesInput,
  output: SavedAnswerCount,
  func: async ({ kysely, catalogSheets }, { jobId, task }) => {
    const { matches } = await collectTask(kysely, task, QuestionMatches)
    return editApplication(kysely, jobId, () => saveQuestionMatches(catalogSheets, jobId, matches))
  },
})
