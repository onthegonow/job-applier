// Where the reading of a job's requirements is. The catalog holds the result and Pikku's run knows
// the rest, so nothing here keeps a state of its own.
import type { z } from 'zod'
import type { SingletonServices } from '#pikku/function'
import { ExtractionSaved, type ExtractionView } from '../job-applier/requirement.schemas.js'
import { getReviewedRequirements } from '../job-applier/requirements.js'
import { goesOnByItself } from '../lib/lost-runs.js'
import { hasEnded, nextRun } from '../lib/start-once.js'
import { ErrorCode } from '../providers/contract.js'
import { assistantById } from '../providers/detect.js'
import { taskQueue } from '../providers/task-queue.js'

type Services = Pick<SingletonServices, 'kysely' | 'catalogSheets' | 'workflowService'>

/** One run for each version of a posting. One that failed can be asked for again. */
export const extractionWork = (jobId: string, sourceHash: string) => ({
  workflow: 'extractRequirements',
  key: JSON.stringify([jobId, sourceHash]),
})

type View = z.infer<typeof ExtractionView>

// By how the steps of `requirements.workflow.ts` start.
const steps = [
  ['Wait out the usage limit', 'limited'],
  ['Wait for the requirements', 'reading'],
  ['Check', 'checking'],
  ['Clear', 'checking'],
] as const
const stepOf = (name: string): View['step'] =>
  steps.find(([start]) => name.startsWith(start))?.[1] ?? 'asking'

export async function readExtraction(
  { kysely, catalogSheets, workflowService }: Services,
  jobId: string,
): Promise<View> {
  const saved = await getReviewedRequirements(catalogSheets, jobId)
  const { sourceHash } = saved
  const read = saved.status === 'ready'
  const at = (state: View['state'], rest: Partial<View> = {}) => ({
    ...{ jobId, sourceHash, state, count: read ? saved.requirements.length : 0 },
    ...{ prioritized: read && saved.prioritized, step: null, runId: null },
    ...{ problem: null, code: null, assistant: null, resumeAt: null },
    ...rest,
  })
  // Those that were saved without priorities are there to use, whatever a later run does.
  const otherwise = read ? 'done' : 'none'
  if ((read && saved.prioritized) || !workflowService) return at(otherwise)
  const work = { ...extractionWork(jobId, sourceHash), again: 'never' as const }
  const { runId } = await nextRun({ kysely, workflowService }, work)
  const run = await workflowService.getRun(runId)
  if (!run) return at(otherwise)
  if (!hasEnded(run.status) || (await goesOnByItself(kysely, run))) {
    const status = await workflowService.getRunStatus(runId)
    const now = status?.steps.find((step) => step.status === 'running') ?? status?.steps.at(-1)
    return at('working', { runId, step: stepOf(now?.name ?? '') })
  }
  // One that found some saved them, so without them here they were removed since.
  if (run.status === 'completed')
    return ExtractionSaved.safeParse(run.output).data?.count === 0
      ? at('done', { runId })
      : at(otherwise)
  const task = await taskQueue(kysely).ofRun(runId)
  const failed = task?.state === 'failed' ? task : undefined
  return at(read ? 'done' : 'failed', {
    runId,
    problem: run.error?.message ?? null,
    code: ErrorCode.safeParse(failed?.errorCode).data ?? null,
    assistant: assistantById(failed?.provider ?? null)?.name ?? null,
    resumeAt: failed?.resumeMs ?? null,
  })
}
