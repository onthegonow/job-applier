import { ConflictError, ServiceUnavailableError, NotFoundError } from '#pikku/error'
import { editApplication, assertOpen } from '../../job-applier/submission.js'
import { pikkuSessionlessFunc } from '#pikku/function'

import {
  OutlineKey,
  OutlineSave,
  OutlineView,
  StartGeneration,
  ResumePlan,
  GenerationStatus,
  GenerationRun,
  Proposal,
} from '../../job-applier/outline.schemas.js'

import { WorkflowRunOutput } from '../workflow/workflow.schemas.js'
import { saveOutline, runPath, lockedPlan } from '../../job-applier/outline.js'
import { permitsLetter } from '../../job-applier/tracker.js'

import {
  assertPosting,
  jobApplierPaths,
  lockedApplication,
  readJson,
  writeJson,
} from '../../job-applier/storage.js'
import { join } from 'node:path'
import { requireText } from '../../providers/settings.js'
import { ErrorCode } from '../../providers/contract.js'
import { assistantById } from '../../providers/detect.js'
import { taskQueue } from '../../providers/task-queue.js'

import { context, resumeContext } from '../../job-applier/document-context.js'
import { readDraft } from '../../job-applier/letters.js'
export const readResumePlan = pikkuSessionlessFunc({
  mcp: true,
  description:
    'Call this after forkResume and before startDocumentGeneration with `document: resume`, which takes the `version` and `contextHash` it returns. It names the job’s active résumé revision, generated from the parent of the job’s own fork, or else from the main for this region.',
  auth: false,
  readonly: true,
  input: OutlineKey,
  output: ResumePlan,
  func: async ({ catalogSheets, kysely, content }, data) => {
    return (await resumeContext({ catalogSheets, kysely, content }, data)).view
  },
})
export const readLetterOutline = pikkuSessionlessFunc({
  mcp: true,
  description:
    'Call this before startDocumentGeneration with `document: letter`, which takes the `version` and `contextHash` it returns. It loads the letter’s outline, job-specific instructions and current evidence, once the application form’s cover letter field was captured or addJob was given `coverLetter`.',
  auth: false,
  readonly: true,
  input: OutlineKey,
  output: OutlineView,
  func: async ({ catalogSheets, kysely, content }, data) =>
    (await context({ catalogSheets, kysely, content }, data)).view,
})
export const changeLetterOutline = pikkuSessionlessFunc({
  description: 'Save a reusable or job-specific outline without changing any letter.',
  auth: false,
  input: OutlineSave,
  output: OutlineView,
  func: async ({ catalogSheets, kysely, content }, data) => {
    if (!(await permitsLetter(catalogSheets, data.id)))
      throw new ConflictError('Capture the cover letter field first.')
    await editApplication(kysely, data.id, () => saveOutline(data))
    return (await context({ catalogSheets, kysely, content }, data)).view
  },
})
export const startDocumentGeneration = pikkuSessionlessFunc({
  mcp: true,
  description:
    'Call this after readResumePlan or readLetterOutline: write a résumé or letter proposal, with `version` and `contextHash` from a fresh readResumePlan (résumé) or readLetterOutline (letter). Then getDocumentGeneration shows the proposal, and startApplicationReview comes when the documents are finished. A repeated call returns the active run.',
  tags: ['outbound'],
  auth: false,
  input: StartGeneration,
  output: WorkflowRunOutput,
  func: async ({ catalogSheets, kysely, content, workflowService }, data, { rpc }) => {
    await assertOpen(kysely, data.id)
    assertPosting(data.id)
    requireText()
    if (!workflowService) throw new ServiceUnavailableError('Workflow storage unavailable.')
    const services = { catalogSheets, kysely, content }
    const resume = data.document === 'resume' ? await resumeContext(services, data) : null
    const snapshot = resume?.snapshot ?? lockedPlan(await context(services, data), data)
    const previousDocument = resume ? null : readDraft(data.id, jobApplierPaths())
    if (
      snapshot.version !== data.version ||
      snapshot.contextHash !== data.contextHash ||
      !snapshot.requirements.length ||
      (previousDocument && previousDocument.version !== data.version)
    )
      throw new ConflictError('Refresh the document and its priorities before generating.')
    if (
      !data.replace &&
      (previousDocument?.current?.edited ||
        previousDocument?.current?.text.trim() ||
        resume?.view.branched)
    )
      throw new ConflictError('Confirm before replacing a draft.')
    return lockedApplication(
      join(jobApplierPaths().local, 'document-starts', data.id),
      async () => {
        const file = runPath(data)
        const previous = readJson<string | null>(file, null)
        const status = previous ? await workflowService.getRunStatus(previous) : null
        if (
          previous &&
          status &&
          !status.completedAt &&
          !['failed', 'cancelled', 'completed', 'succeeded'].includes(status.status)
        )
          return { runId: previous }
        const run = await rpc.startWorkflow('generateReviewedDocument', snapshot)
        writeJson(file, run.runId)
        return run
      },
    )
  },
})
export const getDocumentGeneration = pikkuSessionlessFunc({
  mcp: true,
  description: 'Show the current review stage and the saved proposal for this application.',
  auth: false,
  readonly: true,
  input: GenerationRun,
  output: GenerationStatus,
  func: async ({ kysely, workflowService }, data) => {
    const { id, runId } = data
    if (!workflowService || readJson(runPath(data), null) !== runId)
      throw new NotFoundError('Unknown document run.')
    const status = await workflowService.getRunStatus(runId)
    if (!status) throw new NotFoundError('No workflow status.')
    const result = Proposal.safeParse(status.output)
    const task = await taskQueue(kysely).ofRun(runId)
    const failed = !result.success && task?.state === 'failed'
    return {
      status: result.success
        ? 'ready'
        : status.completedAt || ['failed', 'cancelled'].includes(status.status)
          ? 'failed'
          : 'running',
      step:
        status.steps.find((s) => s.status === 'running')?.name ?? status.steps.at(-1)?.name ?? '',
      assistant: assistantById(task?.provider ?? null)?.name,
      problem: failed ? ErrorCode.safeParse(task.errorCode).data : undefined,
      resumeAt: failed ? (task.resumeMs ?? undefined) : undefined,
      proposal: result.success && result.data.id === id ? result.data : undefined,
    }
  },
})
