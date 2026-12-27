import { ConflictError, NotFoundError, ServiceUnavailableError } from '#pikku/error'
import { pikkuSessionlessFunc } from '#pikku/function'
import { assertDocumentsSettled } from '../../job-applier/document-proposals.js'
import { stepTitle } from '../../lib/step-name.js'
import { assertPosting } from '../../job-applier/storage.js'
import {
  ApplicationStatus,
  DiscoveryResult,
  ApplicationResult,
  ResumeCheckpoint,
  ReviewInput,
  StartApplicationInput,
  StartDiscoveryInput,
  WorkflowRunInput,
  WorkflowRunOutput,
} from './workflow.schemas.js'

const reviewReason = 'Review the prepared application'

export const startDiscovery = pikkuSessionlessFunc({
  description: 'Start a durable local discovery batch.',
  input: StartDiscoveryInput,
  output: WorkflowRunOutput,
  func: async (_services, data, { rpc }) => rpc.startWorkflow('discoverOpportunities', data),
})

export const startApplicationReview = pikkuSessionlessFunc({
  mcp: true,
  description:
    'Call this last, after the job’s posting is saved (addJob, or the browser), its résumé is forked, and the person has answered every résumé and cover letter proposal (decideDocumentProposal): it prepares the application and waits for decideApplicationReview, which getJobApplierRun shows. It is refused while a document is being written or a proposal waits, and says what to do first. It takes no `version` or `contextHash`. Give `region` when the job’s location does not settle it.',
  input: StartApplicationInput,
  output: WorkflowRunOutput,
  func: async ({ kysely, workflowService }, data, { rpc }) => {
    assertPosting(data.jobId)
    await assertDocumentsSettled({ kysely, workflowService }, data.jobId)
    return rpc.startWorkflow('reviewApplication', data)
  },
})

export const getJobApplierRun = pikkuSessionlessFunc({
  mcp: true,
  description: 'Show checkpoints and retry attempts for one application or discovery run.',
  input: WorkflowRunInput,
  output: ApplicationStatus,
  func: async ({ workflowService }, { runId }) => {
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
    const waitingForReview =
      run.workflow === 'reviewApplication' &&
      status.status === 'suspended' &&
      status.steps.some(
        (step) =>
          step.name.includes(reviewReason) &&
          (step.status === 'suspended' || step.status === 'running'),
      )
    const history = waitingForReview ? await workflowService.getRunHistory(runId) : []
    const checkpoint = ResumeCheckpoint.safeParse(
      history.find(
        (step) => step.stepName === 'Prepare local application' && step.status === 'succeeded',
      )?.result,
    )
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
        status.error && !waitingForReview
          ? 'A workflow step failed. Open the local Pikku run timeline for details.'
          : undefined,
      waitingForReview,
      review: checkpoint.data,
    }
  },
})

export const decideApplicationReview = pikkuSessionlessFunc({
  mcp: true,
  description: 'Record the local operator’s review against the displayed résumé fingerprint.',
  input: ReviewInput,
  output: WorkflowRunOutput,
  func: async ({ workflowService }, { runId, approve, resumeSha256 }) => {
    if (!workflowService) throw new ServiceUnavailableError('Workflow storage unavailable')
    const run = await workflowService.getRun(runId)
    if (run?.workflow !== 'reviewApplication' || run.status !== 'suspended') {
      throw new ConflictError('This run is not awaiting application review')
    }
    const history = await workflowService.getRunHistory(runId)
    const checkpoint = ResumeCheckpoint.safeParse(
      history.find(
        (step) => step.stepName === 'Prepare local application' && step.status === 'succeeded',
      )?.result,
    )
    if (!checkpoint.success || checkpoint.data.resumeSha256 !== resumeSha256) {
      throw new ConflictError('Review the exact résumé version prepared for this run')
    }
    if (
      !history.some(
        (step) =>
          step.stepName === '__workflow_approval:' + reviewReason && step.status === 'running',
      )
    ) {
      throw new ConflictError('This run is not at the application review checkpoint')
    }
    await workflowService.approveStep(runId, reviewReason, { approve, resumeSha256 })
    return { runId }
  },
})
