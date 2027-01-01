import type { Kysely } from 'kysely'
import type { DB } from '#job-db/schema.gen.js'
import type { z } from 'zod'
import { refuseInPreview } from '../lib/preview.js'
import { assistantById } from '../providers/detect.js'
import { askedAgain } from '../providers/policy.js'
import { taskQueue } from '../providers/task-queue.js'
import { assessment, pendingAssessments } from './assessment.js'
import { applicationFolder, jobApplierPaths, lockedApplication } from './storage.js'
import { idleSeconds, pendingField, startProgress, type Progress } from './fill-progress.js'
import {
  FillProgress,
  CodexRun as SavedRun,
  CodexStatus as Status,
  MovedFor,
  type TurnRequest,
  type TurnTicket,
} from './codex.schemas.js'
/** The state of one browser request, under a name that fits either assistant. */
export { Status as RequestStatus }
export type Ticket = z.infer<typeof TurnRequest>
export type OwnedTurn = z.infer<typeof TurnTicket>
export type Run = z.infer<typeof SavedRun>
export type Store = Kysely<DB>
const table = 'jobApplierCodexRuns'

// Saves the request only. The workflow owns everything that happens to it next.
export async function enqueue(db: Store, run: Run) {
  refuseInPreview()
  await db
    .insertInto(table)
    .values({ ...run, state: 'queued', updatedAt: Date.now() })
    .onConflict((c) => c.column('requestId').doNothing())
    .execute()
}
export function lookup(db: Store, ticket: Ticket) {
  return db
    .selectFrom(table)
    .selectAll()
    .where('jobId', '=', ticket.jobId)
    .where('requestId', '=', ticket.requestId)
    .executeTakeFirst()
}
type Row = NonNullable<Awaited<ReturnType<typeof lookup>>>
// A person's cancel is a mark. The workflow settles the state once the turn has stopped.
export const cancelled = (row: Pick<Row, 'state' | 'reason'>) =>
  row.reason === 'cancelled' && row.state !== 'done'

/**
 * Why a request left the app's own browser. A human check is kept for good. Any other reason is
 * the row's `reason` while it runs, and its outcome takes that place.
 */
export const movedFor = (row: Pick<Row, 'state' | 'reason' | 'movedFor'>) =>
  MovedFor.safeParse(row.movedFor ?? (row.state === 'running' ? row.reason : null)).data

export async function status(db: Store, ticket: Ticket) {
  const saved = await lookup(db, ticket)
  const row = saved && cancelled(saved) ? { ...saved, state: 'cancelled' } : saved
  if (!row) return Status.parse({ state: 'blocked', threadId: null, reason: 'legacy' })
  // Each request is a task under its own ID, whichever assistant has it.
  const task = await taskQueue(db).peek(row.requestId)
  const app = assistantById(task?.provider ?? null)
  const resumeAt = row.state === 'blocked' ? (task?.resumeMs ?? undefined) : undefined
  const view = {
    ...row,
    assistant: app?.name,
    resumeAt,
    movedFor: movedFor(row),
    quote: (row.state === 'blocked' && row.reason === 'closed' && task?.errorMessage) || undefined,
  }
  if (row.kind !== 'fill') return Status.parse(view)
  const progress = row.progressJson
    ? FillProgress.parse(JSON.parse(row.progressJson))
    : { activityAt: row.updatedAt, fields: [] }
  const field = pendingField(progress)
  if (field && row.state === 'blocked') {
    field.state = 'error'
    field.issue ??= row.reason === 'fileAccess' ? 'fileAccess' : 'browser'
  }
  // A task that a desktop app collects may wait a long time before its first field.
  const waiting = app?.wokenBy === 'plugin' && !progress.fields.length
  return Status.parse({
    ...view,
    progress,
    idleSeconds: waiting || row.waitsFor ? undefined : idleSeconds(progress),
  })
}

export async function stopRun(db: Store, requestId: string) {
  await db
    .updateTable(table)
    .set({ reason: 'cancelled', updatedAt: Date.now() })
    .where('requestId', '=', requestId)
    .where('state', 'in', ['running', 'blocked', 'queued'])
    .execute()
  // One that no worker has ends here. Any other stops at its worker's next call.
  await taskQueue(db).withdraw(requestId)
}
/**
 * The person looked at the page and says an interrupted fill went in. Their word is the only
 * thing that ends an unknown outcome as done. Nothing is entered again.
 */
export async function confirmRun(db: Store, requestId: string) {
  const row = await db
    .updateTable(table)
    .set({ state: 'done', reason: 'checked', updatedAt: Date.now() })
    .where('requestId', '=', requestId)
    .where('kind', '=', 'fill')
    .where('state', '=', 'blocked')
    .where('reason', '=', 'interrupted')
    .returning('requestId')
    .executeTakeFirst()
  return Boolean(row)
}
export async function replaceReviews(db: Store, run: Run) {
  await db
    .updateTable(table)
    .set({ reason: 'cancelled', updatedAt: Date.now() })
    .where('jobId', '=', run.jobId)
    .where('kind', '=', 'review')
    .where('requestId', '!=', run.requestId)
    .where('document', run.document ? '=' : 'is', run.document ?? null)
    .where('state', 'in', ['queued', 'running', 'blocked'])
    .execute()
}

/** Whether the review of a document got no answer and may be asked for again by itself. */
export async function reviewLost(
  db: Store,
  { jobId, document }: Pick<Parameters<typeof assessment>[0], 'jobId' | 'document'>,
) {
  const review = assessment({ jobId, document })
  if (!review?.pending) return false
  const rows = await db
    .selectFrom(table)
    .select(['requestId', 'state', 'reason', 'updatedAt'])
    .where('jobId', '=', jobId)
    .where('kind', '=', 'review')
    .where('document', '=', document)
    .where('state', '!=', 'done')
    .execute()
  const last = rows.find((row) => row.requestId === review.revision)
  if (last?.state !== 'blocked' || !['timeout', 'interrupted'].includes(last.reason ?? ''))
    return false
  // Asking again marks the ones before as cancelled, so their reason no longer tells.
  const tries = rows.map(async (row) => ({
    ended: row.updatedAt,
    message: (await taskQueue(db).peek(row.requestId))?.errorMessage,
  }))
  return askedAgain(await Promise.all(tries))
}

/**
 * Queues the saved review that is current now, once. It reads the file again under its lock,
 * so a revision that was replaced or answered meanwhile is never revived.
 */
export async function queueAssessment(
  db: Store,
  { jobId, document }: { jobId: string; document: NonNullable<Run['document']> },
  paths = jobApplierPaths(),
): Promise<Ticket | undefined> {
  const run = await lockedApplication(applicationFolder(jobId, paths), async () => {
    const review = assessment({ jobId, document }, paths)
    if (!review?.pending || review.dispatch !== 'background') return
    const run = { jobId, document, kind: 'review' as const, requestId: review.revision }
    await enqueue(db, run)
    return run
  })
  if (!run) return
  await replaceReviews(db, run)
  return { jobId, requestId: run.requestId }
}

/** Reviews saved just before the app stopped, which nothing would ever pick up. */
export async function recoverAssessments(db: Store, paths = jobApplierPaths()) {
  for (const key of (await pendingAssessments(db, paths)).requests) {
    const review = assessment(key, paths)
    if (review?.dispatch !== 'background') continue
    if (!(await lookup(db, { jobId: key.jobId, requestId: review.revision })))
      await queueAssessment(db, key, paths)
  }
}

/** One live run per request. The next one starts only if a run ended before the request did. */
export const requestRun = ({ requestId }: Ticket) =>
  ({ workflow: 'dispatchCodex', key: 'request:' + requestId, again: 'when-finished' }) as const

// Pikku can't create a run inside our transaction, so a saved request may have none. These are
// requests whose workflow never started, or ended before the request did.
export function unfinished(db: Store) {
  return db
    .selectFrom(table)
    .select(['jobId', 'requestId'])
    .where('state', 'in', ['queued', 'running'])
    .where('updatedAt', '<', Date.now() - 15000)
    .orderBy('updatedAt')
    .execute()
}

/** The state an ended turn leaves, or `queued` when it may be asked once more. */
function outcome(row: Row, end: { saved: boolean; lost?: boolean; reason: string }) {
  if (end.saved) return { state: 'done', reason: null }
  if (cancelled(row) || end.reason === 'cancelled')
    return { state: 'cancelled', reason: 'cancelled' }
  if (!end.lost) return { state: 'blocked', reason: end.reason }
  // Form entry can't be checked, so it is never repeated. Everything else only reads outside.
  return {
    state: row.kind === 'fill' || row.attempts >= 2 ? 'blocked' : 'queued',
    reason: 'interrupted',
  }
}

// Any other status can still move, so its turn may still be working.
const ended = ['completed', 'failed', 'cancelled', 'compensated', 'compensation_failed']
type Runs = { getRun(runId: string): Promise<{ status: string } | null> }

/** Whether the run holding this request is gone. Rows from before run IDs have no run to ask. */
async function abandonedBy(runs: Runs, row: Row | undefined) {
  if (!row?.runId) return null
  const run = await runs.getRun(row.runId)
  return !run || ended.includes(run.status) ? row.runId : undefined
}

export async function claim(db: Store, runs: Runs, ticket: Ticket, runId: string, saved = false) {
  // Pikku reads runs on its own connection, so ask before the transaction opens.
  const abandoned = await abandonedBy(runs, await lookup(db, ticket))

  return db.transaction().execute(async (tx) => {
    const row = await lookup(tx, ticket)
    if (!row || !['queued', 'running'].includes(row.state)) return { turn: 'over' as const }
    const { requestId } = row
    const settle = (end: { state: string; reason: string | null }) =>
      tx
        .updateTable(table)
        .set({ ...end, updatedAt: Date.now() })
        .where('requestId', '=', requestId)
        .execute()
    if (row.state === 'running' && row.runId === runId && !cancelled(row))
      return { turn: 'mine' as const, attempt: row.attempts }
    if (row.state === 'running' && row.runId !== runId && row.runId !== abandoned)
      return { turn: 'wait' as const }
    if (row.state === 'running' || cancelled(row)) {
      const end = outcome(row, { saved, lost: true, reason: 'interrupted' })
      if (end.state !== 'queued') {
        await settle(end)
        return { turn: 'over' as const }
      }
    }
    // A review only reads frozen text, so it waits for nothing but a review of the same document.
    const busy = await tx
      .selectFrom(table)
      .select('requestId')
      .where('jobId', '=', row.jobId)
      .where('requestId', '!=', requestId)
      .where('state', '=', 'running')
      .where('kind', row.kind === 'review' ? '=' : '!=', 'review')
      .$if(row.kind === 'review', (q) => q.where('document', 'is', row.document))
      .executeTakeFirst()
    if (busy) return { turn: 'wait' as const }
    // All but a review use the browser, which every job and LinkedIn share.
    if (row.kind !== 'review' && !(await taskQueue(tx).seat(runId)))
      return { turn: 'wait' as const }
    const attempt = row.attempts + 1
    await tx
      .updateTable(table)
      .set({ state: 'running', reason: null, runId, attempts: attempt, updatedAt: Date.now() })
      .where('requestId', '=', requestId)
      .execute()
    return { turn: 'mine' as const, attempt }
  })
}

/** Writes only to a turn that is still current: the number outdates one a sleeping Mac left behind. */
export const edit = (db: Store, { requestId, attempt }: OwnedTurn) =>
  db
    .updateTable(table)
    .where('requestId', '=', requestId)
    .where('attempts', '=', attempt)
    .where('state', '=', 'running')

export async function isActive(db: Store, turn: OwnedTurn) {
  const row = await lookup(db, turn)
  return row?.state === 'running' && row.attempts === turn.attempt && !cancelled(row)
}

export async function settle(
  db: Store,
  turn: OwnedTurn,
  end: { saved: boolean; lost?: boolean; reason: string },
) {
  const row = await lookup(db, turn)
  if (row?.state === 'running' && row.attempts === turn.attempt)
    await edit(db, turn)
      .set({ ...outcome(row, end), updatedAt: Date.now() })
      .execute()
  return (await lookup(db, turn))?.state ?? 'blocked'
}

/**
 * Changes a fill's saved progress in one transaction, so calls that overlap each see the last
 * one. Nothing is returned for a turn that is over or was never begun.
 */
export function changeProgress(
  db: Store,
  turn: OwnedTurn,
  change: (progress: Progress) => void,
): Promise<Progress | undefined> {
  return db.transaction().execute(async (tx) => {
    const row = await lookup(tx, turn)
    if (row?.kind !== 'fill' || !row.progressJson || !(await isActive(tx, turn))) return
    const progress = FillProgress.parse(JSON.parse(row.progressJson))
    change(progress)
    await edit(tx, turn)
      .set({ progressJson: JSON.stringify(progress), updatedAt: Date.now() })
      .execute()
    return progress
  })
}

/** Marks a fill as begun, once. From here on it can only finish or be blocked. */
export async function beginFill(db: Store, turn: OwnedTurn) {
  const row = await edit(db, turn)
    .where('progressJson', 'is', null)
    .set({ progressJson: JSON.stringify(startProgress([])), updatedAt: Date.now() })
    .returning('requestId')
    .executeTakeFirst()
  return Boolean(row)
}

/** Whether an earlier fill of this job was completed or is uncertain, so the form may be sent by now. */
export async function formMayBeSent(db: Store, { jobId, requestId }: Ticket) {
  const row = await db
    .selectFrom(table)
    .select('requestId')
    .where('jobId', '=', jobId)
    .where('requestId', '!=', requestId)
    .where('kind', '=', 'fill')
    .where((e) =>
      e.or([e('state', '=', 'done'), e('mayBeSent', '=', 1), e('reason', '=', 'interrupted')]),
    )
    .executeTakeFirst()
  return Boolean(row)
}

/** The person did the check, or opened their browser. False when nothing waits for that. */
export async function goOn(db: Store, { jobId, requestId }: Ticket) {
  const row = await db
    .updateTable(table)
    .set({ waitsFor: null, updatedAt: Date.now() })
    .where('jobId', '=', jobId)
    .where('requestId', '=', requestId)
    .where('state', '=', 'running')
    .where((e) => e.or([e('reason', 'is', null), e('reason', '!=', 'cancelled')]))
    .where('waitsFor', 'is not', null)
    .returning('requestId')
    .executeTakeFirst()
  return Boolean(row)
}

/** Whether a request that waits for the person can go on. It gives its browser seat back meanwhile. */
export async function personReady(db: Store, turn: OwnedTurn, runId: string) {
  if (!(await isActive(db, turn))) return true
  const queue = taskQueue(db)
  if (!(await lookup(db, turn))?.waitsFor) return queue.seat(runId)
  await queue.leaveSeat(runId)
  return false
}

export async function openTurn(db: Store, turn: OwnedTurn) {
  const row = await lookup(db, turn)
  if (row?.state !== 'running' || row.attempts !== turn.attempt || cancelled(row)) return
  // Tools are registered at thread creation. Reuse a field-aware thread for
  // subsequent fills, but never a legacy one or one made for other work.
  const previous = await db
    .selectFrom(table)
    .select('threadId')
    .where('jobId', '=', turn.jobId)
    .where('threadId', 'is not', null)
    .$if(row.kind === 'fill', (q) =>
      q.where('kind', '=', 'fill').where('progressJson', 'is not', null),
    )
    .orderBy('updatedAt', 'desc')
    .executeTakeFirst()
  return {
    run: SavedRun.parse({ ...row, document: row.document ?? undefined }),
    begun: row.kind === 'fill' && row.progressJson !== null,
    threadId: row.threadId ?? previous?.threadId ?? undefined,
  }
}
