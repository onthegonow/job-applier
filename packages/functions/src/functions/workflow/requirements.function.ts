import { ConflictError, ServiceUnavailableError } from '#pikku/error'
import { assertOpen, editApplication } from '../../job-applier/submission.js'
import { pikkuSessionlessFunc, pikkuVoidFunc } from '#pikku/function'
import { readJobSearch } from '../../job-applier/onboarding.js'
import { readTracker } from '../../job-applier/tracker.js'
import {
  acceptExtraction,
  editorRequirements,
  extractionContext,
  extractionPrompt,
  rankRequirements,
  RefusedExtraction,
} from '../../job-applier/requirements.js'
import {
  RankRequirements,
  AnalyzeJobInput,
  Extraction,
  ExtractionSaved,
  ExtractionStarted,
  ExtractionView,
  ReviewJobRequirementInput,
  JobRequirements,
  RequirementCheckpoint,
  ResumeCheckStarted,
  SaveExtractionInput,
  SelectedJobsInput,
  SelectedJobsOutput,
  StartExtractionInput,
  StartExtractionTaskInput,
} from '../../job-applier/requirement.schemas.js'
import { nextRun } from '../../lib/start-once.js'
import { collectTask, startTask } from '../../providers/registry.js'
import { requireText } from '../../providers/settings.js'
import { extractionWork, readExtraction } from '../../requirements/extraction-run.js'
import { comparisonDue, readComparison } from '../../learning/similar-requirements.js'
import { readingDue, takenUpJobs } from '../../requirements/taken-up.js'
import { criterionOf, readReview } from '../../job-applier/assessment.js'
import { editorSnapshot, hasEditor, jobRegion } from '../../job-applier/drafts.js'
import { resumeLines } from '../../job-applier/outline.js'
import { digest, jobApplierPaths, loadJob } from '../../job-applier/storage.js'
import { StartedTextTask } from '../../schemas/assistant/text-task.schemas.js'

export const startRequirementExtraction = pikkuSessionlessFunc({
  mcp: true,
  description:
    'Have the assistant read the requirements of one job from its saved posting, each with a priority: P1 decides who is hired, P2 is weighed too and P3 rarely matters. Until then the app only shows an estimate. Each requirement is saved with its exact words from the posting. `started` is false when this version of the posting is already read or being read. A reading that failed starts again, and with `again` also one that found none, or whose requirements have no priorities yet (`prioritized` is false). Then call readRequirementExtraction until its state is `done` or `failed`, and tell the person the result.',
  tags: ['outbound'],
  auth: false,
  input: StartExtractionInput,
  output: ExtractionStarted,
  func: async ({ kysely, catalogSheets, workflowService }, { jobId, again }, { rpc }) => {
    if (!workflowService) throw new ServiceUnavailableError('Workflow storage unavailable.')
    const services = { kysely, catalogSheets, workflowService }
    const now = await readExtraction(services, jobId)
    const read = now.state === 'done' && ((now.count > 0 && now.prioritized) || !again)
    if (read || now.state === 'working') return { started: false, extraction: now }
    await assertOpen(kysely, jobId)
    requireText()
    const { sourceHash } = now
    const work = { ...extractionWork(jobId, sourceHash), again: 'when-finished' as const }
    const next = await nextRun(services, work)
    let started = !!next.start
    if (next.start)
      try {
        await rpc.startWorkflow('extractRequirements', { jobId, sourceHash }, next.start)
      } catch (error) {
        if (!(await workflowService.getRun(next.runId))) throw error
        started = false
      }
    return { started, extraction: await readExtraction(services, jobId) }
  },
})

export const askForRequirements = pikkuSessionlessFunc({
  description:
    'Have the requirements of a job read when that is still missing and may start by itself, and say where it is.',
  auth: false,
  input: AnalyzeJobInput,
  output: ExtractionView,
  func: async (
    { kysely, catalogSheets, workflowService, workflowRunService, logger },
    { jobId },
    { rpc },
  ) => {
    const now = await readExtraction({ kysely, catalogSheets, workflowService }, jobId)
    const used = { kysely, catalogSheets, workflowService, workflowRunService }
    if (!(await readingDue(used, now))) return now
    try {
      return (await rpc.invoke('startRequirementExtraction', { jobId })).extraction
    } catch (error) {
      logger.warn('The requirements of a job were not asked for.', error as Error)
      return now
    }
  },
})

export const recoverRequirements = pikkuVoidFunc({
  description:
    'Have the requirements read for jobs the person took up, where that was cut off, never started or is about an older posting, ask again for a résumé check that got no answer, and have requirements compared that were not yet.',
  func: async (
    { kysely, catalogSheets, workflowService, workflowRunService, logger },
    _data,
    { rpc },
  ) => {
    const used = { kysely, catalogSheets, workflowService, workflowRunService }
    // Every job uses the person's own assistant, so older ones are caught up a few at a time.
    let room = 3
    for (const jobId of await takenUpJobs(used)) {
      if (!room) return
      try {
        let now = await readExtraction(used, jobId)
        if (await readingDue(used, now)) now = await rpc.invoke('askForRequirements', { jobId })
        const document = now.state === 'done' && resumeOf(jobId)
        if (document && readReview({ jobId, document }).review?.pending) {
          const { started } = await rpc.invoke('checkResumeOnce', { jobId })
          if (started) room--
        }
        // One that cannot start takes no place, so it never holds up the others.
        if (now.state === 'working') room--
        else {
          const compared = await readComparison(used, jobId)
          if (await comparisonDue(used, compared)) {
            const { state } = await rpc.invoke('askForComparison', { jobId })
            if (state === 'working') room--
          }
        }
      } catch (error) {
        logger.warn('The requirements of a job are looked at again later.', error as Error)
      }
    }
  },
})

export const readRequirementExtraction = pikkuSessionlessFunc({
  mcp: true,
  description:
    'Say where the reading of a job’s requirements is: `none` was not started for this version of the posting, `working` waits for the assistant, `done` has `count` requirements saved, or 0 when the posting has none, and `prioritized` when each has its priority, and `failed` says why in `problem`. startRequirementExtraction starts it, also again after it failed.',
  auth: false,
  readonly: true,
  input: AnalyzeJobInput,
  output: ExtractionView,
  func: async ({ kysely, catalogSheets, workflowService }, { jobId }) =>
    readExtraction({ kysely, catalogSheets, workflowService }, jobId),
})

// The steps of `requirements.workflow.ts`. They carry IDs and never a word of the posting. That is
// only in the task's prompt, which is deleted once the requirements are saved.

export const startExtractionTask = pikkuSessionlessFunc({
  description: 'Ask the assistant for the requirements in one version of a posting.',
  auth: false,
  input: StartExtractionTaskInput,
  output: StartedTextTask,
  func: async (
    { kysely, catalogSheets },
    { jobId, sourceHash, provider, again },
    { workflowStep },
  ) => {
    if (!workflowStep) throw new ConflictError('This runs only as a workflow step')
    const search = await readJobSearch(kysely)
    const context = await extractionContext(catalogSheets, jobId, undefined, search)
    if (context.sourceHash !== sourceHash)
      throw new ConflictError('The saved job description changed. Read its requirements again.')
    return startTask(
      kysely,
      {
        // The same on every attempt of this step, so a restart finds the task it started.
        taskId: workflowStep.invocationId,
        runId: workflowStep.runId,
        capability: 'text',
        prompt: extractionPrompt(context, again),
        schema: Extraction,
        effort: 'medium',
        tools: [],
        deadlineMs: 15 * 60_000,
        signal: new AbortController().signal,
      },
      provider,
    )
  },
})

export const saveExtractedRequirements = pikkuSessionlessFunc({
  description: 'Check every quote against the posting, then save the requirements.',
  auth: false,
  input: SaveExtractionInput,
  output: ExtractionSaved,
  func: async ({ kysely, catalogSheets }, { jobId, sourceHash, task, last }) => {
    const extraction = await collectTask(kysely, task, Extraction)
    if (last && !extraction.requirements.length) return { count: 0, refused: null }
    try {
      const { count } = await editApplication(kysely, jobId, () =>
        acceptExtraction(catalogSheets, { jobId, sourceHash, extraction }),
      )
      return { count, refused: null }
    } catch (error) {
      if (!(error instanceof RefusedExtraction)) throw error
      return { count: 0, refused: error.message }
    }
  },
})

/** The résumé that a job is sent with, if it has one in the editor. */
function resumeOf(jobId: string) {
  const paths = jobApplierPaths()
  const region = jobRegion(jobId, loadJob(jobId, paths), paths)
  const document = region === 'EU' ? ('eu' as const) : ('us' as const)
  return region && hasEditor(document, paths.root) ? document : null
}

export const checkResumeOnce = pikkuSessionlessFunc({
  description:
    'Have the job’s current résumé checked against its requirements, the first time only, or again when that got no answer.',
  auth: false,
  input: AnalyzeJobInput,
  output: ResumeCheckStarted,
  func: async ({ catalogSheets, logger }, { jobId }, { rpc }) => {
    // The requirements are saved, so whatever happens here must not make their run fail.
    try {
      const document = resumeOf(jobId)
      if (!document) return { started: false }
      const before = readReview({ jobId, document }).review
      const { requirements } = await editorRequirements(catalogSheets, jobId)
      const snapshot = editorSnapshot(document, jobApplierPaths().root, jobId)
      const criteria = requirements.map(criterionOf)
      const { text } = resumeLines(snapshot)
      const version = digest(snapshot.raw)
      const input = { jobId, document, text, criteria, version }
      const { review } = await rpc.invoke('requestDocumentAssessment', {
        ...input,
        onlyFirst: true,
      })
      return { started: !!review?.pending && review.revision !== before?.revision }
    } catch (error) {
      logger.warn('The résumé was not checked against its requirements.', error as Error)
      return { started: false }
    }
  },
})

export const reviewJobRequirements = pikkuSessionlessFunc({
  description: 'Have the requirements of the selected posting read, without waiting for them.',
  input: ReviewJobRequirementInput,
  output: RequirementCheckpoint,
  func: async ({ catalogSheets, kysely }, { jobId, source }, { rpc }) => {
    if (
      source === 'tracker' &&
      !(await readTracker(kysely, catalogSheets)).jobs.some(
        (j) => j.id === jobId && !j.hiddenFromTracker && !j.applied && j.selected && j.downloaded,
      )
    )
      throw new ConflictError('Select a downloaded job in Tracker before starting.')
    // The application holds the résumé and the letter, and nothing in it is made from these. So it
    // does not wait for them.
    const { state, count } = await rpc.invoke('askForRequirements', { jobId })
    const status = { done: 'ready', working: 'working', none: 'failed', failed: 'failed' } as const
    return { status: status[state], count }
  },
})

export const getJobRequirements = pikkuSessionlessFunc({
  description: 'Read the selected posting’s exact requirement evidence from the local catalog.',
  input: AnalyzeJobInput,
  output: JobRequirements,
  func: async ({ catalogSheets, kysely }, { jobId }) =>
    editorRequirements(catalogSheets, jobId, undefined, await readJobSearch(kysely)),
})

export const listSelectedApplications = pikkuSessionlessFunc({
  description: 'List jobs explicitly selected in the local tracker.',
  input: SelectedJobsInput,
  output: SelectedJobsOutput,
  func: async ({ kysely, catalogSheets }) => ({
    jobs: (await readTracker(kysely, catalogSheets)).jobs
      .filter((j) => !j.hiddenFromTracker && !j.applied && j.selected && j.downloaded)
      .map(({ id, company, title }) => ({ id, company, title })),
  }),
})

export const setRequirementPriority = pikkuSessionlessFunc({
  description:
    'Save the order of a posting’s requirements against the displayed revision, and the priority of one that was moved to another group.',
  auth: false,
  input: RankRequirements,
  output: JobRequirements,
  func: async ({ catalogSheets, kysely }, input) => {
    const search = await readJobSearch(kysely)
    return editApplication(kysely, input.jobId, () =>
      rankRequirements(catalogSheets, input, undefined, search),
    )
  },
})
