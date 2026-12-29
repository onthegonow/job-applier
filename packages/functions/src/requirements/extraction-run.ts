// Where the reading of a job's requirements is. The catalog holds the result and Pikku's run knows
// the rest, so nothing here keeps a state of its own.
import type { z } from 'zod'
import type { SingletonServices } from '#pikku/function'
import type { ExtractionView } from '../job-applier/requirement.schemas.js'
import { getReviewedRequirements } from '../job-applier/requirements.js'
import { hasEnded, nextRun } from '../lib/start-once.js'

type Services = Pick<SingletonServices, 'kysely' | 'catalogSheets' | 'workflowService'>

/** One run for each version of a posting. One that failed can be asked for again. */
export const extractionWork = (jobId: string, sourceHash: string) => ({
  workflow: 'extractRequirements',
  key: JSON.stringify([jobId, sourceHash]),
})

export async function readExtraction(
  { kysely, catalogSheets, workflowService }: Services,
  jobId: string,
): Promise<z.infer<typeof ExtractionView> & { sourceHash: string }> {
  const saved = await getReviewedRequirements(catalogSheets, jobId)
  const { sourceHash } = saved
  const at = (
    state: z.infer<typeof ExtractionView>['state'],
    rest: { count?: number; problem?: string | null; runId?: string } = {},
  ) => ({ jobId, sourceHash, state, count: 0, problem: null, runId: null, ...rest })
  if (saved.status === 'ready') return at('done', { count: saved.requirements.length })
  if (!workflowService) return at('none')
  const work = { ...extractionWork(jobId, sourceHash), again: 'never' as const }
  const { runId } = await nextRun({ kysely, workflowService }, work)
  const run = await workflowService.getRun(runId)
  if (!run) return at('none')
  if (!hasEnded(run.status)) return at('working', { runId })
  // One that ended well saved its requirements, so they were removed since.
  if (run.status === 'completed') return at('none')
  return at('failed', { runId, problem: run.error?.message ?? null })
}
