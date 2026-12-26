import type { z } from 'zod'
import type { RuleCounts } from './learning.schemas.js'
import type { Db } from './learning-store.js'

/**
 * What became of the suggestions of each main résumé, written with and without learned rules. A
 * submission outranks the earlier tick. Runs rebuilt from old output have no rules to compare.
 */
export async function countOutcomes(db: Db): Promise<z.infer<typeof RuleCounts>[]> {
  const rows = await db
    .selectFrom('jobApplierLearningOutcomes as o')
    .innerJoin('jobApplierLearningSuggestions as s', 's.suggestionId', 'o.suggestionId')
    .innerJoin('jobApplierLearningRuns as r', 'r.runId', 's.runId')
    .select(['o.stage', 'o.outcome', 'r.jobId', 'r.resume', 'r.learnedRules'])
    .where('r.recovered', '=', 0)
    .execute()
  const submitted = new Set(rows.filter((r) => r.stage === 'submitted').map((r) => r.jobId))
  const last = rows.filter((r) => r.stage === 'submitted' || !submitted.has(r.jobId))
  const groups = new Map<string, { counts: z.infer<typeof RuleCounts>; jobs: Set<string> }>()
  for (const { resume, learnedRules, outcome, jobId } of last) {
    const learned = learnedRules > 0
    const key = resume + learned
    const counts = { resume, learned, jobs: 0, kept: 0, reworded: 0, reverted: 0, pending: 0 }
    const group = groups.get(key) ?? { counts, jobs: new Set() }
    const ended: 'kept' | 'reworded' | 'reverted' | 'pending' = outcome
    group.counts[ended]++
    group.counts.jobs = group.jobs.add(jobId).size
    groups.set(key, group)
  }
  return [...groups.values()].map((group) => group.counts)
}
