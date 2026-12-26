import { join } from 'node:path'
import { editorSnapshot, hasEditor } from '../job-applier/drafts.js'
import { digest, jobApplierPaths, readJson } from '../job-applier/storage.js'
import { submitted } from '../job-applier/submission.js'
import {
  acceptedText,
  mainResume,
  suggestionsFor,
  type Db,
  type Suggestion,
} from './learning-store.js'

type State = { completed: string[]; status: string; applied: string }
type Resolved = Record<string, { run: string; hash: string }>

/** What became of a decided suggestion, judged by the text the résumé ends up with. */
export function outcomeOf(suggestion: Suggestion, final: string, rejected: boolean) {
  const { proposedText, originalText, placeholder } = suggestion
  const text = final.trim()
  if (text === proposedText.trim() || text === acceptedText(suggestion).trim())
    return 'kept' as const
  if (!text || text === originalText?.trim() || rejected) return 'reverted' as const
  // Filling in the prompt a suggestion left open is what it asked for.
  if (placeholder && text.startsWith(proposedText.trim())) return 'kept' as const
  return 'reworded' as const
}

/**
 * Notes how each suggestion ended when the résumé step is ticked, and again at submission. The
 * tracker change is already saved, so a problem here is logged and no more.
 */
export async function recordOutcomes(
  db: Db,
  current: State & { id: string; region: string },
  next: State,
  paths = jobApplierPaths(),
) {
  const stages = [
    ...(!current.completed.includes('resume') && next.completed.includes('resume')
      ? ['completed' as const]
      : []),
    ...(!submitted(current) && submitted(next) ? ['submitted' as const] : []),
  ]
  if (!stages.length) return
  try {
    const atMs = Date.now()
    const jobId = current.id
    const copies = (['us', 'eu'] as const).filter((region) => hasEditor(region, paths.root))
    const outcomes = (
      await Promise.all(copies.map((region) => copyOutcomes(db, jobId, region, paths)))
    ).flat()
    const resume = mainResume(jobId, current.region === 'EU' ? 'eu' : 'us', paths)
    await db.transaction().execute(async (tx) => {
      for (const stage of stages) {
        await tx
          .insertInto('jobApplierLearningEvents')
          .values({ kind: stage, jobId, resume, atMs })
          .execute()
        // The stage is replaced as a whole: a suggestion that a later run took away counts for nothing.
        await tx
          .deleteFrom('jobApplierLearningOutcomes')
          .where('stage', '=', stage)
          .where('suggestionId', 'in', (e) =>
            e
              .selectFrom('jobApplierLearningSuggestions as s')
              .innerJoin('jobApplierLearningRuns as r', 'r.runId', 's.runId')
              .select('s.suggestionId')
              .where('r.jobId', '=', jobId),
          )
          .execute()
        if (outcomes.length)
          await tx
            .insertInto('jobApplierLearningOutcomes')
            .values(outcomes.map((outcome) => ({ ...outcome, stage, atMs })))
            .execute()
      }
    })
  } catch (error) {
    console.warn('Résumé outcomes were not recorded: ' + (error as Error).name)
  }
}

/** One entry for each suggestion of the newest run, and each older one that was decided. */
async function copyOutcomes(
  db: Db,
  jobId: string,
  region: 'us' | 'eu',
  paths: ReturnType<typeof jobApplierPaths>,
) {
  const suggestions = await suggestionsFor(db, jobId, mainResume(jobId, region, paths))
  if (!suggestions.length) return []
  const { folder, fields } = editorSnapshot(region, paths.root, jobId)
  // The save itself writes this file, so it holds even when a click was never recorded.
  const resolved = readJson<Resolved>(join(folder, 'resolved.json'), {})
  const rejects = await db
    .selectFrom('jobApplierLearningEvents')
    .select(['suggestionId', 'kind'])
    .where('jobId', '=', jobId)
    .where('kind', 'in', ['accept', 'reject'])
    .orderBy('eventId')
    .execute()
  const last = new Map(rejects.map((e) => [e.suggestionId, e.kind]))
  return suggestions.flatMap((s) => {
    const finalText = fields[s.field] ?? ''
    const decision = resolved[s.field]
    if (decision?.run !== s.runId) {
      // An older run's undecided suggestions left the editor when a new run replaced them.
      if (s.runId !== suggestions[0].runId) return []
      return { suggestionId: s.suggestionId, finalText, outcome: 'pending' as const }
    }
    const rejected =
      last.get(s.suggestionId) === 'reject' || decision.hash === digest(s.originalText ?? '')
    const outcome = outcomeOf(s, finalText, rejected)
    return { suggestionId: s.suggestionId, finalText, outcome }
  })
}
