import { join } from 'node:path'
import type { z } from 'zod'
import { editorSnapshot, hasEditor } from '../job-applier/drafts.js'
import { readJobSearch } from '../job-applier/onboarding.js'
import { runPath } from '../job-applier/outline.js'
import { Proposal } from '../job-applier/outline.schemas.js'
import { applicationFolder, digest, jobApplierPaths, readJson } from '../job-applier/storage.js'
import { roleOf } from '../job-applier/title-groups.js'
import { trackedJobs } from '../job-applier/tracked-jobs.js'
import {
  acceptedText,
  mainResume,
  sectionsOf,
  suggestionRows,
  supersede,
  type Db,
} from './learning-store.js'
import type { RecoveredDecisions } from './learning.schemas.js'

type Paths = ReturnType<typeof jobApplierPaths>
type Resolved = Record<string, { run: string; hash: string }>

/** A saved file that cannot be read counts as nothing saved. */
function saved<T>(path: string, fallback: T) {
  try {
    return readJson<T>(path, fallback)
  } catch {
    return fallback
  }
}

/** The runs a job's saved files name: the last one written, and each one with a decision. */
function runsOf(jobId: string, region: 'us' | 'eu', paths: Paths) {
  const resolved = saved<Resolved>(
    join(applicationFolder(jobId, paths), 'resumes', region, 'resolved.json'),
    {},
  )
  const key = { id: jobId, document: 'resume', region: region === 'eu' ? 'EU' : 'US' } as const
  const last = saved<string | null>(runPath(key, paths), null)
  const runs = new Set([last, ...Object.values(resolved).map((d) => d.run)])
  return { resolved, runs: [...runs].filter((run) => !!run && run !== 'manual') as string[] }
}

/**
 * Rebuilds the decisions made before they were recorded, without a model. It compares the text
 * saved with each decision to what the old run proposed. Anything that fits neither side, or
 * both, is stored as unknown. A dry run, the default, only counts.
 */
export async function recoverDecisions(
  db: Db,
  { write = false }: { write?: boolean } = {},
  paths = jobApplierPaths(),
): Promise<z.infer<typeof RecoveredDecisions>> {
  const counts = {
    written: write,
    runs: 0,
    unreadable: 0,
    suggestions: 0,
    accepted: 0,
    rejected: 0,
    unknown: 0,
    undecided: 0,
  }
  const [jobs, search] = await Promise.all([trackedJobs(db).execute(), readJobSearch(db)])
  const roles = search?.targets ?? []
  for (const job of jobs)
    for (const region of ['us', 'eu'] as const) {
      if (!hasEditor(region, paths.root)) continue
      const { resolved, runs } = runsOf(job.jobId, region, paths)
      for (const runId of runs) await recoverRun(job, region, runId, resolved)
    }
  return counts

  async function recoverRun(
    { jobId, title }: { jobId: string; title: string },
    region: 'us' | 'eu',
    runId: string,
    resolved: Resolved,
  ) {
    const known = await db
      .selectFrom('jobApplierLearningRuns')
      .select('runId')
      .where('runId', '=', runId)
      .executeTakeFirst()
    if (known) return
    const old = await db
      .selectFrom('workflowRuns')
      .select(['output', 'createdAt'])
      .where('workflowRunId', '=', runId)
      .executeTakeFirst()
    const result = proposalOf(old?.output)
    if (!old || !result || result.id !== jobId || result.region.toLowerCase() !== region) {
      counts.unreadable++
      return
    }
    // The editor never showed a proposal its reviewer refused.
    if (!result.eligible) return
    const live = await db
      .selectFrom('jobApplierLearningEvents')
      .select('field')
      .where('runId', '=', runId)
      .execute()
    const resume = mainResume(jobId, region, paths)
    const { template } = editorSnapshot(resume, paths.root)
    const rows = suggestionRows(runId, result.changes, sectionsOf(template))
    // Pikku writes ISO times. SQLite's own default has no zone and means UTC.
    const atMs = Date.parse(old.createdAt.replace(/^(\S+) (\S+)$/, '$1T$2Z')) || 0
    const events = rows.flatMap((s) => {
      const decision = resolved[s.field]
      if (decision?.run !== runId) {
        counts.undecided++
        return []
      }
      // This one was already recorded as it happened.
      if (live.some((event) => event.field === s.field)) return []
      const took = decision.hash === digest(acceptedText(s))
      const kept = decision.hash === digest(s.originalText ?? '')
      const kind = took === kept ? 'unknown' : took ? 'accept' : 'reject'
      counts[kind === 'unknown' ? kind : (`${kind}ed` as const)]++
      return {
        kind: kind as 'unknown' | 'accept' | 'reject',
        suggestionId: s.suggestionId,
        runId,
        jobId,
        resume,
        field: s.field,
        section: s.section,
        textBefore: s.originalText,
        textAfter: { accept: acceptedText(s), reject: s.originalText, unknown: null }[kind],
        recovered: 1,
        atMs,
      }
    })
    counts.runs++
    counts.suggestions += rows.length
    if (!write) return
    await db.transaction().execute(async (tx) => {
      await tx
        .insertInto('jobApplierLearningRuns')
        .values({
          runId,
          jobId,
          resume,
          titleGroup: roleOf(title, roles),
          recovered: 1,
          createdMs: atMs,
        })
        .execute()
      if (rows.length) await tx.insertInto('jobApplierLearningSuggestions').values(rows).execute()
      if (events.length) await tx.insertInto('jobApplierLearningEvents').values(events).execute()
      await supersede(tx, jobId, resume, Date.now())
    })
  }
}

function proposalOf(output: string | null | undefined) {
  try {
    const result = Proposal.safeParse(JSON.parse(output ?? 'null'))
    return result.success && result.data.document === 'resume' ? result.data : undefined
  } catch {
    return undefined
  }
}
