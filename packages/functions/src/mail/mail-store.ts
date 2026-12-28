import type { Kysely } from 'kysely'
import type { DB } from '#job-db/schema.gen.js'
import { BadRequestError, NotFoundError } from '#pikku/error'
import { digest } from '../job-applier/storage.js'
import { statusFromMail } from '../job-applier/application-status.js'
import { JobState } from '../job-applier/tracker.schemas.js'
import type { MailItem } from './mail.schemas.js'

const mails = 'jobApplierMail',
  events = 'jobApplierEvents'
const statusKinds = [
  'interview_requested',
  'interview_scheduled',
  'interview_cancelled',
  'offer',
  'rejection',
] as const
const eventKey = (mailbox: string, messageId: string) =>
  digest(JSON.stringify(['mail', mailbox, messageId]))

/** A rejection from before the application was sent is about something else. */
function predates(sentAt: number, applied: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(applied)) return sentAt < Date.parse(applied)
  // The stored day may be the local or the UTC one, so a same-day rejection counts in either.
  const sent = new Date(sentAt)
  const local = new Date(sentAt - sent.getTimezoneOffset() * 60000)
  return [sent, local].every((date) => date.toISOString().slice(0, 10) < applied)
}

/**
 * Works out one application's status again: every filed, received message replayed
 * oldest first over its baseline. Arrival order does not matter, and a message that
 * was moved away no longer counts. Returns what it saved, or null for no change.
 */
export async function applyMail(
  tx: Kysely<DB>,
  jobId: string,
  // A submission moves no mail, so without any there is nothing to work out again.
  { keepWithoutMail = false } = {},
) {
  const app = await tx
    .selectFrom('jobApplierApplications')
    .select(['dataJson', 'version'])
    .where('jobId', '=', jobId)
    .executeTakeFirst()
  if (!app) return null
  const state = JobState.parse(JSON.parse(app.dataJson))
  if (state.hiddenFromTracker) return null
  const rows = await tx
    .selectFrom(mails)
    .select(['kind', 'sentAt'])
    .where('jobId', '=', jobId)
    .where('state', '=', 'filed')
    .where('direction', '=', 'received')
    .where('kind', 'in', statusKinds)
    .orderBy('sentAt')
    .orderBy('messageId')
    .execute()
  if (keepWithoutMail && !rows.length) return null
  const baseline = state.baseline ?? { status: state.status, at: state.statusSetAt }
  const next = { status: baseline.status, statusSetAt: baseline.at }
  for (const row of rows) {
    const kind = row.kind as (typeof statusKinds)[number]
    if (kind === 'rejection' && predates(row.sentAt, state.applied)) continue
    const status = statusFromMail(next, { kind, at: row.sentAt })
    if (!status) continue
    next.status = status
    next.statusSetAt = row.sentAt
  }
  if (next.status === state.status && next.statusSetAt === state.statusSetAt) return null
  const version = app.version + 1
  await tx
    .updateTable('jobApplierApplications')
    .set({ dataJson: JSON.stringify({ ...state, ...next, baseline }), version })
    .where('jobId', '=', jobId)
    .execute()
  return { state: { ...next, baseline }, version, statusChanged: next.status !== state.status }
}

async function requireApplications(tx: Kysely<DB>, jobIds: string[]) {
  if (!jobIds.length) return
  const found = await tx
    .selectFrom('jobApplierApplications')
    .select('jobId')
    .where('jobId', 'in', jobIds)
    .execute()
  if (found.length !== jobIds.length) throw new NotFoundError('Job not found. Refresh the tracker.')
}

const eventRow = (
  mailbox: string,
  mail: Pick<MailItem, 'messageId' | 'threadId' | 'kind' | 'summary' | 'sentAt'>,
  jobId: string | null,
  contact: string | null = null,
) => ({
  eventKey: eventKey(mailbox, mail.messageId),
  mailbox,
  messageId: mail.messageId,
  threadId: mail.threadId,
  jobId,
  contact,
  kind: mail.kind,
  summary: mail.summary,
  occurredAt: mail.sentAt,
})

/**
 * Runs in the caller's transaction when given one, so a checkpoint can commit with it. Mail from
 * the first read of a mailbox is marked, because it is no news.
 */
export async function saveMail(
  db: Kysely<DB>,
  mailbox: string,
  items: MailItem[],
  { backfill = false } = {},
) {
  const save = async (tx: Kysely<DB>) => {
    const filed = items.filter((item) => item.state === 'filed')
    if (filed.some((item) => !item.jobId))
      throw new BadRequestError('Filed mail needs an application.')
    await requireApplications(tx, [...new Set(filed.map((item) => item.jobId!))])
    if (!items.length) return { added: 0, statuses: 0 }
    const sorted = [...items].sort((a, b) => a.sentAt - b.sentAt)
    const inserted = await tx
      .insertInto(mails)
      .values(
        sorted.map(({ candidates, contact: _contact, quoteChecked, ...item }) => ({
          ...item,
          quoteChecked: Number(quoteChecked),
          mailbox,
          filedBy: item.state === 'review' ? null : 'app',
          candidatesJson: JSON.stringify(candidates),
        })),
      )
      .onConflict((c) => c.columns(['mailbox', 'messageId']).doNothing())
      .returning('messageId')
      .execute()
    // A message repeated in one batch was stored once, from its first copy.
    const fresh = new Set(inserted.map((row) => row.messageId))
    const added = sorted.filter((item) => fresh.delete(item.messageId))
    const shown = added.filter((item) => item.state !== 'dismissed')
    if (shown.length)
      await tx
        .insertInto(events)
        .values(
          shown.map((item) => ({
            ...eventRow(mailbox, item, item.state === 'filed' ? item.jobId : null, item.contact),
            backfill: Number(backfill),
          })),
        )
        .onConflict((c) => c.column('eventKey').doNothing())
        .execute()
    let statuses = 0
    for (const jobId of new Set(added.flatMap((i) => (i.state === 'filed' ? [i.jobId!] : []))))
      if ((await applyMail(tx, jobId))?.statusChanged) statuses++
    return { added: added.length, statuses }
  }
  return db.isTransaction ? save(db) : db.transaction().execute(save)
}

/** The person's decision: file a message under an application, or dismiss it with null. */
export async function fileMail(
  db: Kysely<DB>,
  { mailbox, messageId, jobId }: { mailbox: string; messageId: string; jobId: string | null },
) {
  await db.transaction().execute(async (tx) => {
    const mail = await tx
      .selectFrom(mails)
      .selectAll()
      .where('mailbox', '=', mailbox)
      .where('messageId', '=', messageId)
      .executeTakeFirstOrThrow(() => new NotFoundError('Message not found.'))
    if (jobId) await requireApplications(tx, [jobId])
    await tx
      .updateTable(mails)
      .set({ jobId, state: jobId ? 'filed' : 'dismissed', filedBy: 'person' })
      .where('mailbox', '=', mailbox)
      .where('messageId', '=', messageId)
      .execute()
    if (jobId)
      await tx
        .insertInto(events)
        .values(eventRow(mailbox, { ...mail, kind: mail.kind as MailItem['kind'] }, jobId))
        .onConflict((c) => c.column('eventKey').doUpdateSet({ jobId }))
        .execute()
    else
      await tx
        .updateTable(events)
        .set({ jobId })
        .where('eventKey', '=', eventKey(mailbox, messageId))
        .execute()
    const previous = mail.state === 'filed' ? mail.jobId : null
    for (const id of new Set([previous, jobId])) if (id) await applyMail(tx, id)
  })
}
