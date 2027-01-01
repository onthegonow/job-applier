import type { SingletonServices } from '#pikku/function'
import { hasEnded } from '../lib/start-once.js'
import type { Sources, Work } from './action-items.js'
import { hasCopy } from './drafts.js'
import { readDraft } from './letters.js'
import { active, submitted } from './outreach.js'
import { documentProposals } from './document-proposals.js'
import { jobApplierPaths } from './storage.js'
import { needsLetter } from './tracker.js'

type Job = Sources['jobs'][number]
export type Progress = NonNullable<Sources['progress']>

const day = 24 * 3600_000
/** An application without outreach is offered for this long. Later it is no longer news. */
const outreachDays = 14

/** Work that a restart of the app cut off starts again by itself, so it gets this long first. */
const startsAgainMs = 15 * 60_000
type Ended = { status: string; updatedAt: Date; error?: { message?: string } } | null | undefined
/** Whether a failed run was only cut off just now. Later, nothing started it again: it failed. */
export const justCutOff = (run: Ended, now: number) =>
  run?.status === 'failed' &&
  /lost its worker/.test(run.error?.message ?? '') &&
  run.updatedAt.getTime() > now - startsAgainMs

/**
 * The step an application stands still at: nothing works on it and nothing on it waits for the
 * person, so without a yes here it would go no further. Null when there is nothing to offer.
 */
export function nextStep(job: Job, { boards, fields }: Sources, progress: Progress) {
  const { busy, written, unwritten, unprepared, now } = progress
  if (!active(job) || job.requests.length || busy.has(job.id)) return null
  const done = (step: Job['completed'][number]) => job.completed.includes(step)

  if (submitted(job)) {
    const board = boards[job.id]
    const leads = board?.leads ?? []
    const sent = leads.filter(({ state }) => state === 'sent')
    if (sent.length) {
      // A reply, and a message that is not sent yet, have their own item.
      const over = leads.every(({ state }) => state === 'sent')
      const today = sent.some((l) => !l.sentAtApproximate && (l.sentAt ?? 0) > now - day)
      return over && today ? ({ kind: 'applicationDone', revision: '' } as const) : null
    }
    const applied = Date.parse(job.applied)
    if (done('outreach') || leads.length || board?.search) return null
    if (!(applied > now - outreachDays * day) || (board?.checked && !board.error)) return null
    return { kind: 'outreachNext', revision: board?.error ?? '' } as const
  }

  // Only a job the person starred is under way.
  if (!job.selected || !job.downloaded) return null
  if (!done('resume') && !written.has(job.id)) return { kind: 'resumeNext', revision: '' } as const
  if (!job.pages && !done('form') && job.application)
    return { kind: 'formNext', revision: '' } as const
  if (!done('letter') && unwritten.has(job.id)) return { kind: 'letterNext', revision: '' } as const
  if (!done('resume')) {
    const failed = unprepared.get(job.id)
    return failed
      ? ({ kind: 'prepareFailed', revision: failed } as const)
      : ({ kind: 'prepareNext', revision: '' } as const)
  }
  const forms = new Set(fields.filter((f) => f.jobId === job.id).map((f) => f.formId))
  for (const { formId } of job.verifiedPages ?? []) forms.delete(formId)
  if (done('form') || !forms.size) return null
  return { kind: 'fillNext', revision: [...forms].sort().join() } as const
}

/** Reads what `nextStep` needs of the jobs that are not sent yet. */
export async function readProgress(
  {
    kysely,
    catalogSheets,
    workflowService,
    workflowRunService: runs,
  }: Pick<SingletonServices, 'kysely' | 'catalogSheets' | 'workflowService' | 'workflowRunService'>,
  jobs: Job[],
  working: Work[],
  now: number,
  paths = jobApplierPaths(),
): Promise<Progress> {
  const busy = new Set(
    working.flatMap(({ jobId, state, kind }) =>
      jobId && state !== 'blocked' && kind !== 'company' ? [jobId] : [],
    ),
  )
  const unprepared = new Map<string, string>()
  const seen = new Set<string>()
  for (const workflowName of ['reviewApplication', 'fillSavedAnswers'])
    // The newest comes first, so only that one counts for a job.
    for (const run of (await runs?.listRuns({ workflowName, limit: 100 })) ?? []) {
      const jobId = (run.input as { jobId?: string } | null)?.jobId
      const key = workflowName + ':' + jobId
      if (!jobId || seen.has(key)) continue
      seen.add(key)
      if (justCutOff(run, now)) busy.add(jobId)
      else if (run.status === 'failed' && workflowName === 'reviewApplication')
        unprepared.set(jobId, run.id)
      // A suspended one waits at its gate, which has its own item.
      else if (!hasEnded(run.status) && run.status !== 'suspended') busy.add(jobId)
    }
  const written = new Set<string>()
  const unwritten = new Set<string>()
  for (const job of jobs) {
    if (!job.selected || !job.downloaded || !active(job) || submitted(job)) continue
    const copied = (['us', 'eu'] as const).some((side) => hasCopy(paths.root, side, job.id))
    const both = (['resume', 'letter'] as const).map((document) =>
      documentProposals({ kysely, workflowService }, job.id, document, paths),
    )
    const [resumes, letters] = await Promise.all(both)
    if (copied || resumes.length) written.add(job.id)
    for (const { state, runId } of [...resumes, ...letters])
      if (state === 'failed' && justCutOff(await workflowService?.getRun(runId), now))
        busy.add(job.id)
    if (job.cover !== 'allowed' || readDraft(job.id, paths).current?.text.trim()) continue
    if (await needsLetter(catalogSheets, job.id)) unwritten.add(job.id)
  }
  return { busy, written, unwritten, unprepared, now }
}
