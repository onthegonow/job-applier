import { NotFoundError, ServiceUnavailableError } from '#pikku/error'
import { pikkuSessionlessFunc } from '#pikku/function'
import { readPreparedResume } from '../../job-applier/applications.js'
import { ResumeCheckpoint, WorkflowRunInput } from './workflow.schemas.js'

export const viewPreparedResume = pikkuSessionlessFunc({
  description: 'Open the exact prepared résumé linked to a local application workflow.',
  readonly: true,
  input: WorkflowRunInput,
  errors: [NotFoundError, ServiceUnavailableError],
  func: async ({ workflowService }, { runId }) => {
    if (!workflowService) throw new ServiceUnavailableError('Workflow storage unavailable.')
    const run = await workflowService.getRun(runId)
    if (run?.workflow !== 'reviewApplication') throw new NotFoundError('Application run not found.')
    const history = await workflowService.getRunHistory(runId)
    const checkpoint = ResumeCheckpoint.safeParse(
      history.find(
        (step) => step.stepName === 'Prepare local application' && step.status === 'succeeded',
      )?.result,
    )
    if (!checkpoint.success) throw new NotFoundError('The run has no completed résumé preparation.')
    try {
      const { pdf, filename } = await readPreparedResume(
        checkpoint.data.jobId,
        checkpoint.data.resumeSha256,
      )
      return new Response(new Uint8Array(pdf), {
        headers: {
          'Content-Type': 'application/pdf',
          'Content-Disposition':
            'inline; filename="' +
            filename.replace(/[^A-Za-z0-9.-]/g, '_') +
            '"; filename*=UTF-8' +
            "''" +
            encodeURIComponent(filename),
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
        },
      })
    } catch {
      throw new NotFoundError('The prepared résumé changed or is unavailable. Prepare it again.')
    }
  },
})
