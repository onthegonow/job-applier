import { ConflictError, NotFoundError, ServiceUnavailableError } from '#pikku/error'
import { pikkuSessionlessFunc } from '#pikku/function'
import {
  applicationReviewGate,
  applicationReviewReason,
  preparedPacket,
  reviewBlocked,
  waitingReview,
} from '../../job-applier/application-review.js'
import { assertDocumentsSettled } from '../../job-applier/document-proposals.js'
import { resumeForReview } from '../../job-applier/document-context.js'
import { nextRun } from '../../lib/start-once.js'
import { stepTitle } from '../../lib/step-name.js'
import { assertPosting } from '../../job-applier/storage.js'
import { assertOpen } from '../../job-applier/submission.js'
import {
  ApplicationStatus,
  DiscoveryResult,
  ApplicationResult,
  ReviewInput,
  StartApplicationInput,
  StartDiscoveryInput,
  StartedReview,
  WorkflowRunInput,
  WorkflowRunOutput,
} from '../../schemas/workflow/workflow.schemas.js'

export const startDiscovery = pikkuSessionlessFunc({
  description: 'Start a durable local discovery batch.',
  input: StartDiscoveryInput,
  output: WorkflowRunOutput,
  func: async (_services, data, { rpc }) => rpc.startWorkflow('discoverOpportunities', data),
})

export const startApplicationReview = pikkuSessionlessFunc({
  mcp: true,
  description:
    'Call this last, after the job’s posting is saved (addJob, or the browser), its résumé is forked, and the person has answered the résumé proposal (decideDocumentProposal) and seen the cover letter: it prepares the application and waits for decideApplicationReview, which getJobApplierRun shows. The application is only used after their yes there. It is refused while a document is being written, suggestions wait or a cover letter that was asked for is missing, and says what to do first. A job has one prepared application: a repeated call returns the one that is there (`existing`), and once a document changed it replaces it. Tell the person what `note` says. It takes no `version` or `contextHash`. Give `region` when the job’s location does not settle it.',
  input: StartApplicationInput,
  output: StartedReview,
  func: async (
    { kysely, content, catalogSheets, workflowService, workflowRunService },
    data,
    { rpc },
  ) => {
    if (!workflowService || !workflowRunService)
      throw new ServiceUnavailableError('Workflow storage unavailable')
    const { jobId } = data
    assertPosting(jobId)
    await assertOpen(kysely, jobId)
    await assertDocumentsSettled({ kysely, catalogSheets, workflowService }, jobId)
    const { note } = await resumeForReview({ kysely, content }, jobId, data.region)
    const waiting = await waitingReview(
      { catalogSheets, workflowService, workflowRunService },
      jobId,
      data.region,
    )
    if (waiting) return { runId: waiting, existing: true, note }
    // Also one that is still being prepared. Calls at the same moment get the same run.
    const { runId, start } = await nextRun(
      { kysely, workflowService },
      { workflow: 'reviewApplication', key: 'review:' + jobId, again: 'when-finished' },
    )
    if (start)
      try {
        await rpc.startWorkflow('reviewApplication', data, start)
      } catch (error) {
        if (!(await workflowService.getRun(runId))) throw error
      }
    return { runId, existing: !start, note }
  },
})

export const getJobApplierRun = pikkuSessionlessFunc({
  mcp: true,
  description:
    'Show checkpoints and retry attempts for one application or discovery run. `waitingForReview` is true only while the prepared application still holds the job’s documents. Otherwise `outdated` says what to do first.',
  input: WorkflowRunInput,
  output: ApplicationStatus,
  func: async ({ kysely, catalogSheets, workflowService }, { runId }) => {
    if (!workflowService) throw new ServiceUnavailableError('Workflow storage unavailable')
    const run = await workflowService.getRun(runId)
    const status = await workflowService.getRunStatus(runId)
    if (
      !run ||
      !status ||
      (run.workflow !== 'reviewApplication' && run.workflow !== 'discoverOpportunities')
    ) {
      throw new NotFoundError('Job Applier run not found')
    }
    const atGate =
      run.workflow === 'reviewApplication' &&
      status.status === 'suspended' &&
      status.steps.some(
        (step) =>
          step.name.includes(applicationReviewReason) &&
          (step.status === 'suspended' || step.status === 'running'),
      )
    const history = atGate ? await workflowService.getRunHistory(runId) : []
    const packet = preparedPacket(history)
    const blocked =
      packet &&
      (await reviewBlocked({ kysely, catalogSheets, workflowService }, packet, { peek: true }))
    const result =
      run.workflow === 'reviewApplication'
        ? ApplicationResult.safeParse(status.output)
        : DiscoveryResult.safeParse(status.output)
    return {
      runId,
      workflow:
        run.workflow === 'reviewApplication'
          ? ('reviewApplication' as const)
          : ('discoverOpportunities' as const),
      status: status.status,
      startedAt: status.startedAt.toISOString(),
      completedAt: status.completedAt?.toISOString(),
      steps: status.steps.map((step) => ({
        ...step,
        name: stepTitle(step.name),
      })),
      traceId: run.wire?.traceparent?.split('-')[1],
      output: result.data,
      error:
        status.error && !atGate
          ? 'A workflow step failed. Open the local Pikku run timeline for details.'
          : blocked
            ? blocked.open
              ? 'A résumé or cover letter for this job is being written or waits for your answer. Prepare the application after that.'
              : 'This prepared application is out of date. Prepare it again.'
            : undefined,
      waitingForReview: atGate && !blocked,
      outdated: blocked?.next,
      review: packet,
    }
  },
})

export const decideApplicationReview = pikkuSessionlessFunc({
  mcp: true,
  description:
    'Record the local operator’s review against the displayed résumé fingerprint. A yes is refused once the job’s résumé or cover letter changed, is being written or waits for an answer, and says what to do first.',
  input: ReviewInput,
  output: WorkflowRunOutput,
  func: async ({ kysely, catalogSheets, workflowService }, { runId, approve, resumeSha256 }) => {
    if (!workflowService) throw new ServiceUnavailableError('Workflow storage unavailable')
    const run = await workflowService.getRun(runId)
    if (run?.workflow !== 'reviewApplication' || run.status !== 'suspended') {
      throw new ConflictError('This run is not awaiting application review')
    }
    const history = await workflowService.getRunHistory(runId)
    const packet = preparedPacket(history)
    if (packet?.resumeSha256 !== resumeSha256) {
      throw new ConflictError('Review the exact résumé version prepared for this run')
    }
    if (
      !history.some((step) => step.stepName === applicationReviewGate && step.status === 'running')
    ) {
      throw new ConflictError('This run is not at the application review checkpoint')
    }
    const blocked =
      approve && (await reviewBlocked({ kysely, catalogSheets, workflowService }, packet))
    if (blocked) throw new ConflictError(blocked.next)
    await workflowService.approveStep(runId, applicationReviewReason, { approve, resumeSha256 })
    return { runId }
  },
})
