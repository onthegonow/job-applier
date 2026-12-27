import type { SingletonServices } from '#pikku/function'
import { ResumeCheckpoint } from '../functions/workflow/workflow.schemas.js'
import { openGates } from './action-items.js'
import { packetIsCurrent } from './applications.js'
import type { Region } from './storage.js'
import { permitsLetter } from './tracker.js'

export const applicationReviewReason = 'Review the prepared application'
export const applicationReviewGate = '__workflow_approval:' + applicationReviewReason

type Runs = {
  workflowService: NonNullable<SingletonServices['workflowService']>
  workflowRunService: NonNullable<SingletonServices['workflowRunService']>
}

/** What a run prepared, from its history. */
export const preparedPacket = (steps: { stepName: string; status: string; result?: unknown }[]) =>
  ResumeCheckpoint.safeParse(
    steps.find(
      ({ stepName, status }) => stepName === 'Prepare local application' && status === 'succeeded',
    )?.result,
  ).data

/**
 * The prepared application of this job that still waits for the person and still holds its documents.
 * Any other one that waits is cancelled, so Pikku never resumes it and nobody can approve it. That is
 * safe because a run at this gate has done nothing outside the app, and its approval could only end
 * as `changed`.
 */
export async function waitingReview(
  {
    catalogSheets,
    workflowService,
    workflowRunService,
  }: Runs & Pick<SingletonServices, 'catalogSheets'>,
  jobId: string,
  region?: Region,
): Promise<string | null> {
  const letterAllowed = await permitsLetter(catalogSheets, jobId)
  let current: string | null = null
  // The newest comes first.
  for (const gate of await openGates(workflowRunService)) {
    if (gate.jobId !== jobId || gate.step !== applicationReviewGate) continue
    const packet = preparedPacket(await workflowService.getRunHistory(gate.runId))
    if (!current && packet && (await packetIsCurrent(packet, letterAllowed, region)))
      current = gate.runId
    else await workflowService.updateRunStatus(gate.runId, 'cancelled')
  }
  return current
}
