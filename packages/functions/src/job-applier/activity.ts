import { queue } from './outreach.js'
import type { SingletonServices } from '#pikku/function'
import type { z } from 'zod'
import { Subject } from './assessment.schemas.js'
import { assessment } from './assessment.js'
import {
  cancelled,
  lookup,
  RequestStatus,
  status as requestStatus,
  type Store,
} from './codex-queue.js'
import { DocumentKey } from './outline.schemas.js'
import { generationSentence } from '../lib/step-name.js'
import { runPath } from './outline.js'
import { PostingVersion } from './requirement.schemas.js'
import { readJson, jobApplierPaths } from './storage.js'
import type { TrackerActivity, TrackerRow } from './tracker.schemas.js'

export { RequestStatus, requestStatus }
const requests = 'jobApplierCodexRuns'
/** Browser requests that stopped, or wait for the person. Only IDs and the reason's code, never what was asked. */
export const stoppedRequests = (db: Store) =>
  db
    .selectFrom(requests)
    .select(['requestId', 'jobId', 'kind', 'reason', 'document', 'state', 'waitsFor'])
    .where((e) =>
      e.or([
        e('state', '=', 'blocked'),
        e.and([e('state', '=', 'running'), e('waitsFor', 'is not', null)]),
      ]),
    )
    .execute()

/** Whether an assistant has this assessment, or gets it soon. One whose request stopped has nobody. */
export async function beingAnswered(db: Store, review: ReturnType<typeof assessment>) {
  if (!review?.pending || review.dispatch !== 'background') return false
  const row = await lookup(db, { jobId: review.jobId, requestId: review.revision })
  return !row || (!cancelled(row) && ['queued', 'running'].includes(row.state))
}

// Return only display metadata. Workflow inputs include private application documents.
export async function trackerActivity(
  db: Store,
  jobs: z.infer<typeof TrackerRow>[],
  runs?: Pick<NonNullable<SingletonServices['workflowRunService']>, 'listRuns' | 'getRunSteps'>,
  paths = jobApplierPaths(),
) {
  const activity: z.infer<typeof TrackerActivity>[] = []
  const ids = new Set(jobs.map((j) => j.id))
  const q = await queue(db)
  for (const [jobId, b] of Object.entries(q.boards)) {
    if (!ids.has(jobId)) continue
    const pending = b.leads.filter((l) =>
      ['queued', 'sending', 'blocked', 'uncertain'].includes(l.state),
    )
    if (b.search || q.run?.jobId === jobId || pending.length || b.error)
      activity.push({
        jobId,
        kind: 'outreach',
        state:
          q.run?.jobId === jobId || pending.some((l) => l.state === 'sending')
            ? 'running'
            : b.search || pending.some((l) => l.state === 'queued')
              ? 'queued'
              : 'blocked',
        step: pending.map((l) => l.name + ' · ' + l.state).join(', ') || undefined,
      })
  }
  const [reviews, companies, generating, reading] = await Promise.all([
    db
      .selectFrom(requests)
      .select(['jobId', 'state', 'document', 'threadId', 'requestId'])
      .where('kind', '=', 'review')
      .where('state', 'in', ['queued', 'running', 'blocked'])
      .where((e) => e.or([e('reason', 'is', null), e('reason', '!=', 'cancelled')]))
      .execute(),
    db
      .selectFrom('jobApplierCompanies')
      .select('companyId')
      .where('researchDue', 'is not', null)
      .execute(),
    runs?.listRuns({ workflowName: 'generateReviewedDocument', status: 'running' }) ?? [],
    runs?.listRuns({ workflowName: 'extractRequirements', status: 'running' }) ?? [],
  ])
  for (const { jobId, state: rawState, document, threadId, requestId } of reviews) {
    const state = String(rawState)
    const key = Subject.safeParse({ jobId, document })
    if (!ids.has(jobId) || !key.success) continue
    const saved = assessment(key.data, paths)
    if (
      saved?.pending &&
      saved.revision === requestId &&
      (state === 'queued' || state === 'running' || state === 'blocked')
    )
      activity.push({
        jobId,
        kind: 'review',
        state,
        document: key.data.document,
        threadId: threadId ?? undefined,
        requestId,
      })
  }
  for (const { companyId } of companies) {
    const job =
      jobs.find((j) => j.companyId === companyId && j.applied) ??
      jobs.find((j) => j.companyId === companyId)
    if (job) activity.push({ jobId: job.id, kind: 'company', state: 'queued' })
  }
  for (const run of generating) {
    const key = DocumentKey.safeParse(run.input)
    if (
      !key.success ||
      !ids.has(key.data.id) ||
      readJson<string | null>(runPath(key.data, paths), null) !== run.id
    )
      continue
    const steps = await runs!.getRunSteps(run.id)
    const step = steps.find((s) => s.status === 'running') ?? steps.at(-1)
    activity.push({
      jobId: key.data.id,
      kind: 'generation',
      document: key.data.document,
      state: 'running',
      step: step && generationSentence(step.stepName),
    })
  }
  for (const run of reading) {
    const posting = PostingVersion.safeParse(run.input)
    if (posting.success && ids.has(posting.data.jobId))
      activity.push({ jobId: posting.data.jobId, kind: 'requirements', state: 'running' })
  }
  return activity
}
