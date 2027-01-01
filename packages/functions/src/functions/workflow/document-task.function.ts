import type { z } from 'zod'
import { ConflictError } from '#pikku/error'
import { pikkuSessionlessFunc } from '#pikku/function'
import {
  acceptDraft,
  acceptReview,
  draftTask,
  lookUpIn,
  reviewTask,
} from '../../job-applier/document-model.js'
import { beingAnswered } from '../../job-applier/activity.js'
import { assessment, assessmentTask } from '../../job-applier/assessment.js'
import { AssessmentResult } from '../../job-applier/assessment.schemas.js'
import { draftPage, pageWith, withPageNotes } from '../../job-applier/page-fit.js'
import { withRequirements } from '../../job-applier/document-context.js'
import { keepAssessment, lookForAssessment } from '../../job-applier/document-evidence.js'
import { editApplication } from '../../job-applier/submission.js'
import { readExtraction } from '../../requirements/extraction-run.js'
import {
  ApprovedLines,
  AskedAssessment,
  AssessmentAnswered,
  CoverageAnswer,
  CoverageFindings,
  CoverageRequest,
  DocumentContext,
  DraftAnswer,
  DraftFit,
  DraftRequest,
  MeasureRequest,
  PageFit,
  Proposal,
  ResumeCoverage,
  ResumesAsked,
  ReviewAnswer,
  ReviewRequest,
  ReviewedDocument,
  Written,
} from '../../job-applier/outline.schemas.js'
import { approvedLinesFor, resumesOf } from '../../learning/approved-lines.js'
import { recordSuggestions } from '../../learning/learning-store.js'
import { preferencesFor } from '../../learning/preferences.js'
import { collectTask, startTask } from '../../providers/registry.js'
import type { TaskRequest } from '../../providers/contract.js'
import { StartedTextTask } from '../../schemas/assistant/text-task.schemas.js'

/** One text task under the step's own key, so a step that runs again finds what it started. */
function request<T>(
  step: { invocationId: string; runId: string } | undefined,
  task: Pick<TaskRequest<T>, 'prompt' | 'effort' | 'deadlineMs'> & { schema: z.ZodType<T> },
): TaskRequest<T> {
  if (!step) throw new ConflictError('This runs only as a workflow step')
  return {
    ...task,
    taskId: step.invocationId,
    runId: step.runId,
    capability: 'text',
    tools: [],
    signal: new AbortController().signal,
  }
}

export const takeInRequirements = pikkuSessionlessFunc({
  description:
    'Give the writer the requirements as they are now, and say when they are an estimate.',
  auth: false,
  input: DocumentContext,
  output: DocumentContext,
  func: async ({ kysely, catalogSheets, content, workflowService }, data) => {
    const { count } = await readExtraction({ kysely, catalogSheets, workflowService }, data.id)
    return withRequirements({ kysely, catalogSheets, content }, data, !count)
  },
})
export const findResumeCoverage = pikkuSessionlessFunc({
  description:
    'Find the assessment of exactly this résumé and these requirements, or prepare a new one.',
  auth: false,
  input: DocumentContext,
  output: ResumeCoverage,
  func: async ({ kysely }, data) =>
    editApplication(kysely, data.id, () => lookForAssessment(kysely, data)),
})
export const checkAskedCoverage = pikkuSessionlessFunc({
  description: 'Say whether an assessment that was asked for before the run is over.',
  auth: false,
  input: AskedAssessment,
  output: AssessmentAnswered,
  func: async ({ kysely }, { revision, ...key }) => {
    const review = assessment(key)
    return { over: review?.revision !== revision || !(await beingAnswered(kysely, review)) }
  },
})
export const startResumeCoverage = pikkuSessionlessFunc({
  description: 'Have the résumé judged as it is, before anyone writes a suggestion.',
  auth: false,
  input: CoverageRequest,
  output: StartedTextTask,
  func: async ({ kysely }, { provider, review }, { workflowStep }) =>
    startTask(kysely, request(workflowStep, assessmentTask(review)), provider),
})
export const saveResumeCoverage = pikkuSessionlessFunc({
  description: 'Check every citation, then save the findings unless a newer assessment is there.',
  auth: false,
  input: CoverageAnswer,
  output: CoverageFindings,
  func: async ({ kysely }, { review, seen, task }, { rpc }) => {
    const { schema } = assessmentTask(review)
    const { findings } = AssessmentResult.pick({ findings: true }).parse(
      await collectTask(kysely, task, schema),
    )
    findings.sort((a, b) => a.number - b.number)
    await editApplication(kysely, review.jobId, () =>
      keepAssessment(kysely, review, findings, seen),
    )
    await rpc.invoke('keepLinesSoon', { jobId: review.jobId })
    return { findings }
  },
})
export const findApprovedLines = pikkuSessionlessFunc({
  description:
    'Find the wording the person approved in other résumés or letters that this one could use.',
  auth: false,
  input: DocumentContext,
  output: ApprovedLines,
  func: async ({ kysely }, data) => approvedLinesFor(kysely, data),
})
export const measureResumePage = pikkuSessionlessFunc({
  description: 'Measure how many lines the résumé has left on its page, as its PDF is laid out.',
  auth: false,
  input: DocumentContext,
  output: PageFit,
  func: async (_services, data) => pageWith(data),
})
export const measureDraftPage = pikkuSessionlessFunc({
  description:
    'Measure the page again with all the suggestions in it, and without the shorter lines.',
  auth: false,
  input: MeasureRequest,
  output: DraftFit,
  func: async (_services, { data, changes }) => draftPage(data, changes),
})
export const notePageLimit = pikkuSessionlessFunc({
  description: 'Measure the reviewed suggestions, and say in them what the page limit means.',
  auth: false,
  input: ReviewedDocument,
  output: Proposal,
  func: async (_services, { data, result }) =>
    withPageNotes(data, result, await draftPage(data, result.changes)),
})
export const startDocumentDraft = pikkuSessionlessFunc({
  description: 'Give the frozen prompt, résumé and ranked evidence to the writer.',
  auth: false,
  input: DraftRequest,
  output: StartedTextTask,
  func: async ({ kysely, logger }, { provider, data }, { workflowStep }) => {
    const preferences = await preferencesFor({ kysely, logger }, data, workflowStep?.runId)
    return startTask(kysely, request(workflowStep, draftTask(data, preferences)), provider)
  },
})
export const lookUpResumes = pikkuSessionlessFunc({
  description:
    'Say whether the writer asks for the résumé that an approved line stood in, and find it.',
  auth: false,
  input: DraftAnswer,
  output: ResumesAsked,
  func: async ({ kysely }, { data, task }) => {
    const ids = lookUpIn(await collectTask(kysely, task, draftTask(data).schema))
    if (!ids) return { asked: false, resumes: [] }
    return { asked: true, resumes: await resumesOf(kysely, data.approvedLines ?? [], ids) }
  },
})
export const saveDocumentDraft = pikkuSessionlessFunc({
  description: 'Collect the draft and check it against the document.',
  auth: false,
  input: DraftAnswer,
  output: Written,
  func: async ({ kysely }, { data, task }) =>
    acceptDraft(data, await collectTask(kysely, task, draftTask(data).schema)),
})
export const startDocumentReview = pikkuSessionlessFunc({
  description: 'Give the draft to one independent reviewer, who amends it and cites the result.',
  auth: false,
  input: ReviewRequest,
  output: StartedTextTask,
  func: async ({ kysely, logger }, { provider, data }, { workflowStep }) => {
    const preferences = await preferencesFor({ kysely, logger }, data, workflowStep?.runId)
    return startTask(kysely, request(workflowStep, reviewTask(data, preferences)), provider)
  },
})
export const saveDocumentReview = pikkuSessionlessFunc({
  description: 'Collect the review, check every citation and keep the amended document.',
  auth: false,
  input: ReviewAnswer,
  output: Proposal,
  func: async ({ kysely, logger }, { data, task }, { workflowStep }) => {
    // The run's output is the proposal.
    const result = acceptReview(data, await collectTask(kysely, task, reviewTask(data).schema))
    await recordSuggestions({ kysely, logger }, data, result, workflowStep?.runId)
    return result
  },
})
