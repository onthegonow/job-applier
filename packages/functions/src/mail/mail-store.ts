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

/**
 * Brings one application up to date with its filed, received mail. All of it is
 * replayed oldest first, so mail that arrives late still counts in its place, and
 * statusFromMail skips whatever is not newer than the last status decision.
 */
async function applyMail(tx: Kysely<DB>, jobId: string) {
  const app = await tx
    .selectFrom('jobApplierApplications')
    .select(['dataJson', 'version'])
    .where('jobId', '=', jobId)
    .executeTakeFirst()
  if (!app) return false
  const state = JobState.parse(JSON.parse(app.dataJson))
  if (state.hiddenFromTracker) return false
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
  const before = { status: state.status, statusSetAt: state.statusSetAt }
  for (const row of rows) {
    const kind = row.kind as (typeof statusKinds)[number]
    const status = statusFromMail(state, { kind, at: row.sentAt })
    if (!status) continue
    state.status = status
    state.statusSetAt = row.sentAt
  }
  if (state.statusSetAt === before.statusSetAt) return false
  await tx
    .updateTable('jobApplierApplications')
    .set({ dataJson: JSON.stringify(state), version: app.version + 1 })
    .where('jobId', '=', jobId)
    .execute()
  return state.status !== before.status
}

export async function saveMail(db: Kysely<DB>, mailbox: string, items: MailItem[]) {
  return db.transaction().execute(async (tx) => {
    let added = 0
    let statuses = 0
    const jobs = new Set<string>()
    for (const item of [...items].sort((a, b) => a.sentAt - b.sentAt)) {
      // A thread the person filed keeps its later mail on the same job.
      const person = await tx
        .selectFrom(mails)
        .select('jobId')
        .where('mailbox', '=', mailbox)
        .where('threadId', '=', item.threadId)
        .where('filedBy', '=', 'person')
        .where('jobId', 'is not', null)
        .where('sentAt', '<', item.sentAt)
        .orderBy('sentAt', 'desc')
        .executeTakeFirst()
      const jobId = person?.jobId ?? item.jobId
      const state = person ? 'filed' : item.state
      if (state === 'filed' && !jobId) throw new BadRequestError('Filed mail needs an application.')
      const { candidates, ...fields } = item
      const inserted = await tx
        .insertInto(mails)
        .values({
          ...fields,
          mailbox,
          jobId,
          state,
          filedBy: state === 'review' ? null : 'app',
          candidatesJson: JSON.stringify(candidates),
        })
        .onConflict((c) => c.columns(['mailbox', 'messageId']).doNothing())
        .returning('messageId')
        .executeTakeFirst()
      if (!inserted) continue
      added++
      if (state === 'dismissed') continue
      await tx
        .insertInto(events)
        .values({
          eventKey: eventKey(mailbox, item.messageId),
          mailbox,
          messageId: item.messageId,
          threadId: item.threadId,
          jobId,
          kind: item.kind,
          summary: item.summary,
          occurredAt: item.sentAt,
        })
        .onConflict((c) => c.column('eventKey').doNothing())
        .execute()
      if (state === 'filed' && jobId) jobs.add(jobId)
    }
    for (const jobId of jobs) if (await applyMail(tx, jobId)) statuses++
    return { added, statuses }
  })
}

/** The person's decision: file a message under an application, or dismiss it with null. */
export async function fileMail(
  db: Kysely<DB>,
  { mailbox, messageId, jobId }: { mailbox: string; messageId: string; jobId: string | null },
) {
  await db.transaction().execute(async (tx) => {
    const mail = await tx
      .selectFrom(mails)
      .select(['threadId', 'sentAt'])
      .where('mailbox', '=', mailbox)
      .where('messageId', '=', messageId)
      .executeTakeFirstOrThrow(() => new NotFoundError('Message not found.'))
    if (jobId)
      await tx
        .selectFrom('jobApplierApplications')
        .select('jobId')
        .where('jobId', '=', jobId)
        .executeTakeFirstOrThrow(() => new NotFoundError('Job not found. Refresh the tracker.'))
    await tx
      .updateTable(mails)
      .set({ jobId, state: jobId ? 'filed' : 'dismissed', filedBy: 'person' })
      .where('mailbox', '=', mailbox)
      .where('messageId', '=', messageId)
      .execute()
    const moved = [messageId]
    if (jobId) {
      const later = await tx
        .updateTable(mails)
        .set({ jobId, state: 'filed', filedBy: 'app' })
        .where('mailbox', '=', mailbox)
        .where('threadId', '=', mail.threadId)
        .where('sentAt', '>', mail.sentAt)
        .where((eb) => eb.or([eb('filedBy', 'is', null), eb('filedBy', '!=', 'person')]))
        .returning('messageId')
        .execute()
      moved.push(...later.map((row) => row.messageId))
    }
    await tx
      .updateTable(events)
      .set({ jobId })
      .where(
        'eventKey',
        'in',
        moved.map((id) => eventKey(mailbox, id)),
      )
      .execute()
    if (jobId) await applyMail(tx, jobId)
  })
}
