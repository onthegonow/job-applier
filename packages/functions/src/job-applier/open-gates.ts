import type { SingletonServices } from '#pikku/function'
import { JobId } from '../functions/applications/application-cli.schemas.js'
import { HELD } from './pause.js'

type Runs = Pick<NonNullable<SingletonServices['workflowRunService']>, 'listRuns' | 'getRunSteps'>
export type Gate = { runId: string; step: string; jobId: string | null }

/** How Pikku names the step of an approval, before its reason. */
export const approvalGate = '__workflow_approval:'
const page = 100

/**
 * Runs waiting at an approval gate for the person. A run that Pause holds, or that waits for an
 * assistant's task, is not.
 */
export async function openGates(runs?: Runs): Promise<Gate[]> {
  const gates: Gate[] = []
  if (!runs) return gates
  for (let offset = 0; ; offset += page) {
    const suspended = await runs.listRuns({
      status: 'suspended',
      limit: page,
      offset,
    })
    for (const run of suspended) {
      if (run.error?.code === HELD || run.workflow === 'waitForTextTask') continue
      const steps = await runs.getRunSteps(run.id)
      const open = steps.find(
        (step) =>
          step.stepName.startsWith(approvalGate) &&
          (step.status === 'running' || step.status === 'suspended'),
      )
      if (!open) continue
      // Only the job's ID is read from the input. The rest may be private.
      const input: Record<string, unknown> = run.input ?? {}
      const jobId = JobId.safeParse(input.jobId ?? input.id)
      gates.push({ runId: run.id, step: open.stepName, jobId: jobId.data ?? null })
    }
    if (suspended.length < page) break
  }
  return gates
}
