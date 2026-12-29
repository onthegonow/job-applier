import { searchWork } from '../job-search/job-search-run.js'
import { join } from 'node:path'
import { z } from 'zod'
import type { Store } from './codex-queue.js'
import { jobApplierPaths, readJson, digest } from './storage.js'
import { queue, type Queue } from './outreach.js'
import { failureKey } from './outreach-run.js'
import { failedCheckKey } from '../mail/mail-scan.js'
import { saveLocal } from '../providers/task-access.js'
import type { FeedInput } from './inbox.schemas.js'
const defaultHours = 8
const settingsFile = () => join(jobApplierPaths().local, 'inbox-settings.json')
export const settings = () =>
  z
    .object({
      mailbox: z.string().email().optional(),
      enabled: z.boolean().default(false),
      scanIntervalHours: z.number().positive().finite().default(defaultHours),
    })
    .parse(readJson(settingsFile(), {}))
/** Saves which mailbox email checks read. The file stays the person's own, with its other keys. */
export function saveMailSettings(change: { mailbox?: string | null; enabled?: boolean }) {
  const { mailbox, ...rest } = {
    ...readJson<Record<string, unknown>>(settingsFile(), {}),
    ...change,
  }
  saveLocal(settingsFile(), mailbox ? { ...rest, mailbox } : rest)
  return settings()
}
const inbox = 'jobApplierInbox',
  events = 'jobApplierEvents',
  subs = 'jobApplierSubscribers'
// Reconcile the persisted monitor snapshot too, in case the worker stopped after saving it.
export async function publishReplies(db: Store, saved?: Queue['boards']) {
  const boards = saved ?? (await queue(db)).boards
  for (const [jobId, board] of Object.entries(boards)) {
    for (const lead of board.leads) {
      if (lead.state !== 'replied' || !lead.reply?.trim()) continue
      const eventKey =
        'linkedin-reply:' + digest(JSON.stringify([jobId, lead.id, lead.reply.trim()]))
      if (
        await db
          .selectFrom(events)
          .select('sequence')
          .where('eventKey', '=', eventKey)
          .executeTakeFirst()
      )
        continue
      await db
        .insertInto(events)
        .values({
          eventKey,
          jobId,
          contact: lead.id,
          kind: 'linkedinReply',
          occurredAt: lead.replyDetectedAt ?? board.checked ?? Date.now(),
          summary:
            lead.name.slice(0, 150) + ' replied on LinkedIn. Review the conversation in Step 4.',
        })
        .onConflict((c) => c.column('eventKey').doNothing())
        .execute()
    }
  }
}

/** What this mailbox's subscribers may read after a place in the feed. */
const after = (db: Store, sequence: number, mailbox?: string) =>
  db
    .selectFrom(events)
    .where('sequence', '>', sequence)
    .where((eb) => eb.or([eb('mailbox', 'is', null), eb('mailbox', '=', mailbox ?? '')]))
const lastRead = async (db: Store, sessionId: string) =>
  (
    await db
      .selectFrom(subs)
      .select('lastSequence')
      .where('sessionId', '=', sessionId)
      .executeTakeFirst()
  )?.lastSequence ?? 0

/**
 * How many updates a subscriber has not read, past a place, that are worth waking someone for. A
 * workflow that simply completed is routine: it is read at the next check.
 */
export async function newUpdates(db: Store, session: string, sequence: number) {
  const place = Math.max(sequence, await lastRead(db, session))
  const { updates, newest } = await after(db, place, settings().mailbox)
    .where('eventKey', 'not like', 'workflow:%:completed')
    .select((e) => [e.fn.countAll<number>().as('updates'), e.fn.max('sequence').as('newest')])
    .executeTakeFirstOrThrow()
  return { updates, newest }
}

/**
 * One page of updates for a subscriber, who acknowledges it to read the next. With `newsSince`
 * it is the tray's news: every update recorded after that time, without what the first read of a
 * mailbox found.
 */
export async function feed(
  db: Store,
  input: z.infer<typeof FeedInput>,
  config = settings(),
  busy = false,
  newsSince?: number,
) {
  const { mailbox, enabled } = config
  const sessionId = input.session
  if (input.ack !== undefined) {
    const last = await db
      .selectFrom(events)
      .select('sequence')
      .where('sequence', '=', input.ack)
      .executeTakeFirst()
    if (last)
      await db
        .insertInto(subs)
        .values({ sessionId, lastSequence: input.ack })
        .onConflict((c) =>
          c
            .column('sessionId')
            .doUpdateSet({ lastSequence: input.ack! })
            .where('lastSequence', '<', input.ack!),
        )
        .execute()
  }
  const state = mailbox
    ? await db.selectFrom(inbox).selectAll().where('mailbox', '=', mailbox).executeTakeFirst()
    : undefined
  const rows = await after(db, await lastRead(db, sessionId), mailbox)
    .selectAll()
    .orderBy('sequence')
    .$if(newsSince === undefined, (q) => q.limit(30))
    .$if(newsSince !== undefined, (q) =>
      q.where('recordedAt', '>', newsSince!).where('backfill', '=', 0),
    )
    .execute()
  return {
    configured: !!mailbox,
    enabled,
    busy,
    lastCheck: state?.cursorMs ?? 0,
    error: state?.lastError ?? null,
    events: rows.map(({ messageId, contact, mailbox: account, kind, ...row }) => ({
      sequence: row.sequence,
      jobId: row.jobId,
      kind,
      summary: row.summary,
      occurredAt: row.occurredAt,
      recordedAt: row.recordedAt,
      url:
        messageId && account
          ? 'https://mail.google.com/mail/u/?authuser=' +
            encodeURIComponent(account) +
            '#all/' +
            messageId
          : kind === 'linkedinReply' &&
              contact &&
              /^https:\/\/(www\.)?linkedin\.com\/in\/[\w%.-]+\/?$/.test(contact)
            ? contact
            : null,
    })),
  }
}

// Use Pikku's run service. Never forward workflow inputs, outputs or error bodies.
export async function collectOutcomes(
  db: Store,
  runs: Pick<
    NonNullable<import('#pikku/function').SingletonServices['workflowRunService']>,
    'listRuns'
  >,
  now = Date.now(),
) {
  const marker = ':workflow-checkpoint'
  // Workflows that record their own outcome before they fail, and how that event's key begins.
  const ownOutcome: Record<string, (input: Record<string, unknown>, runId: string) => string> = {
    dispatchCodex: ({ requestId }) => 'codex:' + String(requestId) + ':',
    linkedinOutreach: (_input, runId) => failureKey(runId),
    reviewApplicationInbox: (_input, runId) => failedCheckKey(runId),
  }
  const previous = await db
    .selectFrom(subs)
    .select('lastSequence')
    .where('sessionId', '=', marker)
    .executeTakeFirst()
  const since = (previous?.lastSequence ?? now - 300000) - 10000
  for (let offset = 0; ; offset += 50) {
    const page = await runs.listRuns({ limit: 50, offset })
    for (const r of page) {
      const occurredAt = new Date(r.updatedAt).getTime()
      if (occurredAt < since || !['completed', 'failed', 'cancelled'].includes(r.status)) continue
      // Part of another run, which reports the outcome.
      if (r.workflow === 'waitForTextTask' || r.workflow === 'backUpTextTask') continue
      // Setup shows its own checks where the person started them, and a wake is about other updates.
      if (['checkAssistant', 'lookUpMailboxes', 'wakeMainThread'].includes(r.workflow)) continue
      // It writes its own outcome with what it found, also after it was cut off.
      if (r.workflow === searchWork.workflow) continue
      // Only a newer prepared application cancels one, and that one has its own item.
      if (r.workflow === 'reviewApplication' && r.status === 'cancelled') continue
      const own = ownOutcome[r.workflow]?.(r.input ?? {}, r.id)
      const quiet = ['reviewApplicationInbox', 'linkedinOutreach', 'reconcileApplications']
      if (r.status === 'completed' && (own || quiet.includes(r.workflow))) continue
      const recorded =
        own &&
        (await db
          .selectFrom(events)
          .select('eventKey')
          .where('eventKey', 'like', own + '%')
          .executeTakeFirst())
      if (recorded) continue
      // A check that failed again for the same reason adds no second event.
      if (
        r.workflow === 'reviewApplicationInbox' &&
        (await db
          .selectFrom(inbox)
          .select('mailbox')
          .where('lastError', 'is not', null)
          .executeTakeFirst())
      )
        continue
      const jobId = r.input?.jobId ?? r.input?.id
      await db
        .insertInto(events)
        .values({
          eventKey: 'workflow:' + r.id + ':' + r.status,
          jobId: typeof jobId === 'string' ? jobId : null,
          kind: r.workflow,
          summary: r.workflow + ' · ' + r.status,
          occurredAt,
        })
        .onConflict((c) => c.column('eventKey').doNothing())
        .execute()
    }
    if (page.length < 50) break
  }
  await db
    .insertInto(subs)
    .values({ sessionId: marker, lastSequence: now })
    .onConflict((c) => c.column('sessionId').doUpdateSet({ lastSequence: now }))
    .execute()
}
