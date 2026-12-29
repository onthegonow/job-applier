import { ConflictError, ServiceUnavailableError } from '#pikku/error'
import { assertOpen, editApplication } from '../../job-applier/submission.js'
import { pikkuSessionlessFunc } from '#pikku/function'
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
import { StartedTextTask } from '../../schemas/assistant/text-task.schemas.js'

export const startRequirementExtraction = pikkuSessionlessFunc({
  mcp: true,
  description:
    'Have the assistant read the requirements of one job from its saved posting, ranked by what matters to the employer. Until then the app only shows an estimate. Each requirement is saved with its exact words from the posting. `started` is false when this version of the posting is already read or being read. A reading that failed starts again, and with `again` also one that found none. Then call readRequirementExtraction until its state is `done` or `failed`, and tell the person the result.',
  tags: ['outbound'],
  auth: false,
  input: StartExtractionInput,
  output: ExtractionStarted,
  func: async ({ kysely, catalogSheets, workflowService }, { jobId, again }, { rpc }) => {
    if (!workflowService) throw new ServiceUnavailableError('Workflow storage unavailable.')
    const services = { kysely, catalogSheets, workflowService }
    const now = await readExtraction(services, jobId)
    const read = now.state === 'done' && (now.count > 0 || !again)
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

export const readRequirementExtraction = pikkuSessionlessFunc({
  mcp: true,
  description:
    'Say where the reading of a job’s requirements is: `none` was not started for this version of the posting, `working` waits for the assistant, `done` has `count` requirements saved, or 0 when the posting has none, and `failed` says why in `problem`. startRequirementExtraction starts it, also again after it failed.',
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

export const reviewJobRequirements = pikkuSessionlessFunc({
  description: 'Have the requirements of the selected posting read, without waiting for them.',
  input: ReviewJobRequirementInput,
  output: RequirementCheckpoint,
  func: async ({ catalogSheets, kysely, logger }, { jobId, source }, { rpc }) => {
    if (
      source === 'tracker' &&
      !(await readTracker(kysely, catalogSheets)).jobs.some(
        (j) => j.id === jobId && !j.hiddenFromTracker && !j.applied && j.selected && j.downloaded,
      )
    )
      throw new ConflictError('Select a downloaded job in Tracker before starting.')
    try {
      const { extraction } = await rpc.invoke('startRequirementExtraction', { jobId })
      const status = extraction.state === 'done' ? ('ready' as const) : ('working' as const)
      return { status, count: extraction.count }
    } catch (error) {
      // The application holds the résumé and the letter, and nothing in it is made from these.
      logger.warn('The requirements of a prepared application are not read yet.', error as Error)
      return { status: 'failed' as const, count: 0 }
    }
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
  description: 'Save a complete per-posting qualification order against the displayed revision.',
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
