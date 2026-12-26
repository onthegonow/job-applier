import type { Kysely, Selectable } from 'kysely'
import type { DB } from '#job-db/schema.gen.js'
import type { z } from 'zod'
import { refuseInPreview } from '../lib/preview.js'
import { idleSeconds, pendingField } from './fill-progress.js'
import { FillProgress, CodexRun, CodexStatus, type CodexTicket } from './codex.schemas.js'
export type Ticket = z.infer<typeof CodexTicket>
export type Run = z.infer<typeof CodexRun>
export type Store = Kysely<DB>
const table = 'jobApplierCodexRuns'
export async function enqueue(db: Store, run: Run) {
  refuseInPreview()
  const { jobId, kind, document } = run
  if (kind === 'review')
    await db
      .updateTable(table)
      .set({ state: 'cancelled', updatedAt: Date.now() })
      .where('jobId', '=', jobId)
      .where('kind', '=', kind)
      .where('requestId', '!=', run.requestId)
      .where('document', document ? '=' : 'is', document ?? null)
      .where('state', 'in', ['queued', 'running', 'blocked'])
      .execute()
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
export async function status(db: Store, ticket: Ticket) {
  const row = await lookup(db, ticket)
  if (row?.kind === 'fill') {
    const progress = row.progressJson
      ? FillProgress.parse(JSON.parse(row.progressJson))
      : { activityAt: row.updatedAt, fields: [] }
    const field = pendingField(progress)
    if (field && row.state === 'blocked') {
      field.state = 'error'
      field.issue ??= row.reason === 'fileAccess' ? 'fileAccess' : 'browser'
    }
    return CodexStatus.parse({ ...row, progress, idleSeconds: idleSeconds(progress) })
  }
  return CodexStatus.parse(row ?? { state: 'blocked', threadId: null, reason: 'legacy' })
}
export async function stopRun(db: Store, requestId: string) {
  await db
    .updateTable(table)
    .set({ state: 'cancelled', updatedAt: Date.now() })
    .where('requestId', '=', requestId)
    .where('state', 'in', ['running', 'blocked', 'queued'])
    .execute()
}
export async function claim(db: Store, ticket: Ticket) {
  return db.transaction().execute(async (tx) => {
    const active = await tx
      .selectFrom(table)
      .select('requestId')
      .where('jobId', '=', ticket.jobId)
      .where('state', '=', 'running')
      .executeTakeFirst()
    if (active) return
    const row = await tx
      .updateTable(table)
      .set((e) => ({
        state: 'running',
        reason: null,
        updatedAt: Date.now(),
        attempts: e('attempts', '+', 1),
      }))
      .where('jobId', '=', ticket.jobId)
      .where('requestId', '=', ticket.requestId)
      .where('state', '=', 'queued')
      .returningAll()
      .executeTakeFirst()
    if (!row) return
    // Dynamic tools are registered at thread creation. Reuse a field-aware
    // thread for subsequent fills, including retries, but never a legacy one.
    const previous = await tx
      .selectFrom(table)
      .select('threadId')
      .where('jobId', '=', ticket.jobId)
      .where('threadId', 'is not', null)
      .$if(row.kind === 'fill', (q) => q.where('progressJson', 'is not', null))
      .orderBy('updatedAt', 'desc')
      .executeTakeFirst()
    return {
      run: CodexRun.parse({ ...row, document: row.document ?? undefined }),
      threadId: row.threadId ?? previous?.threadId ?? undefined,
      attempt: row.attempts,
    }
  })
}
export async function recoverRuns(
  db: Store,
  blocked: (tx: Store, row: Selectable<DB[typeof table]>) => Promise<void>,
) {
  // No automatic repeat of form entry after a crash. Other incomplete turns can resume once.
  const now = Date.now()
  await db.transaction().execute(async (tx) => {
    const rows = await tx
      .updateTable(table)
      .set((e) => ({
        state: e
          .case()
          .when('kind', '=', 'fill')
          .then('blocked')
          .when('attempts', '>=', 2)
          .then('blocked')
          .else('queued')
          .end(),
        reason: 'interrupted',
        updatedAt: now - 60000,
      }))
      .where('state', '=', 'running')
      .where('updatedAt', '<', now - 360000)
      .returningAll()
      .execute()
    // A blocked run gets no workflow, so its outcome is recorded with the change itself.
    for (const row of rows) if (row.state === 'blocked') await blocked(tx, row)
  })
  return db
    .selectFrom(table)
    .select(['jobId', 'requestId'])
    .where('state', '=', 'queued')
    .where('updatedAt', '<', now - 15000)
    .orderBy('updatedAt')
    .limit(12)
    .execute()
}
