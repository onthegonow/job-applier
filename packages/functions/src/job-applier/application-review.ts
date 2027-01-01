import type { z } from 'zod'
import type { SingletonServices } from '#pikku/function'
import { ResumeCheckpoint } from '../schemas/workflow/workflow.schemas.js'
import { packetIsCurrent } from './applications.js'
import { unsettledDocuments } from './document-proposals.js'
import { approvalGate, openGates, type Gate } from './open-gates.js'
import type { Region } from './storage.js'
import { permitsLetter } from './tracker.js'

export const applicationReviewReason = 'Review the prepared application'
export const applicationReviewGate = approvalGate + applicationReviewReason

/** One prepared application at a time for each job. */
export const reviewWork = (jobId: string) => ({
  workflow: 'reviewApplication' as const,
  key: 'review:' + jobId,
})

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
    if (!current && packet && (await packetIsCurrent(packet, letterAllowed, { region })))
      current = gate.runId
    else await workflowService.updateRunStatus(gate.runId, 'cancelled')
  }
  return current
}

type Checks = Pick<SingletonServices, 'kysely' | 'catalogSheets' | 'workflowService'>
export type Blocked = NonNullable<Awaited<ReturnType<typeof unsettledDocuments>>>

/** Why a prepared application cannot be approved now, and what comes first. Null when it can. */
export async function reviewBlocked(
  services: Checks,
  packet: z.infer<typeof ResumeCheckpoint>,
  { peek = false } = {},
): Promise<Blocked | null> {
  const { jobId } = packet
  const unsettled = await unsettledDocuments(services, jobId)
  if (unsettled) return unsettled
  const letterAllowed = await permitsLetter(services.catalogSheets, jobId)
  if (await packetIsCurrent(packet, letterAllowed, { peek })) return null
  return {
    open: false,
    next: `The job’s documents changed after this application was prepared, so it cannot be approved. Call startApplicationReview (${JSON.stringify({ jobId })}) again and show the person the new one.`,
  }
}

export type CheckedGate = Gate & { blocked?: Blocked | null }

/** The gates, with what blocks each prepared application now. */
export async function checkedGates(
  services: Checks & Pick<SingletonServices, 'logger'>,
  gates: Gate[],
): Promise<CheckedGate[]> {
  const { workflowService, logger } = services
  const check = async (gate: Gate): Promise<CheckedGate> => {
    if (gate.step !== applicationReviewGate || !workflowService) return gate
    try {
      const packet = preparedPacket(await workflowService.getRunHistory(gate.runId))
      return packet
        ? { ...gate, blocked: await reviewBlocked(services, packet, { peek: true }) }
        : gate
    } catch (error) {
      // One job that cannot be read must not hide the whole list. Its approval checks again.
      logger.warn('A prepared application could not be checked.', error as Error)
      return gate
    }
  }
  return Promise.all(gates.map(check))
}
