import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import type { Store } from './codex-queue.js'
import { jobApplierPaths, readJson, digest, applicationFolder } from './storage.js'
import { queue, type Queue } from './outreach.js'
import { failureKey } from './outreach-run.js'
import { interviewing, statusFromMail } from './application-status.js'
import { JobState } from './tracker.schemas.js'
import type { MailEvent, InboxBatch, AttributedBatch, FeedInput } from './inbox.schemas.js'
const defaultHours = 8
export const scanCutoff = (now: number, hours = defaultHours) => now - hours * 3600000
export const settings = () =>
  z
    .object({
      mailbox: z.string().email().optional(),
      enabled: z.boolean().default(false),
      scanIntervalHours: z.number().positive().finite().default(defaultHours),
    })
    .parse(readJson(join(jobApplierPaths().local, 'inbox-settings.json'), {}))
const inbox = 'jobApplierInbox',
  events = 'jobApplierEvents',
  subs = 'jobApplierSubscribers'
// Recover a lost worker even when no process remains to report its timeout.
export async function expireInboxWorker(db: Store, mailbox: string, now = Date.now()) {
  await db.transaction().execute(async (tx) => {
    const row = await tx
      .selectFrom(inbox)
      .select('leaseId')
      .where('mailbox', '=', mailbox)
      .where('leaseUntil', '<=', now)
      .where('leaseId', 'is not', null)
      .executeTakeFirst()
    if (!row?.leaseId) return
    const expired = await tx
      .updateTable(inbox)
      .set({ leaseId: null, leaseUntil: 0, lastError: 'timeout' })
      .where('mailbox', '=', mailbox)
      .where('leaseId', '=', row.leaseId)
      .where('leaseUntil', '<=', now)
      .returning('mailbox')
      .executeTakeFirst()
    if (!expired) return
    await tx
      .insertInto(events)
      .values({
        eventKey: 'scan-failure:' + row.leaseId,
        mailbox,
        kind: 'inboxFailure',
        occurredAt: now,
        summary:
          'Gmail worker timed out without returning a result. The previous checkpoint is intact. Retry Check email.',
      })
      .onConflict((c) => c.column('eventKey').doNothing())
      .execute()
  })
}

export async function begin(
  db: Store,
  mailbox: string,
  manual: boolean,
  now = Date.now(),
  hours = defaultHours,
) {
  await expireInboxWorker(db, mailbox, now)
  const id = randomUUID()
  await db
    .insertInto(inbox)
    .values({ mailbox })
    .onConflict((c) => c.doNothing())
    .execute()
  const row = await db
    .updateTable(inbox)
    .set({ leaseId: id, leaseUntil: now + 900000, lastAttempt: now })
    .where('mailbox', '=', mailbox)
    .where('leaseUntil', '<=', now)
    .where('lastAttempt', '<=', manual ? now : scanCutoff(now, hours))
    .returningAll()
    .executeTakeFirst()
  return {
    id: row ? id : '',
    mailbox,
    start: row?.cursorMs ? row.cursorMs - 3600000 : now - 7 * 86400000,
    end: now,
  }
}
type Mail = z.infer<typeof MailEvent>
type Candidate = {
  jobId: string
  company: string
  role: string
  references: string[]
  applied: string
  contacts: { id: string; name: string; sentAt?: number }[]
}
const norm = (s?: string) =>
  s?.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase().replace(/\/$/, '')
export function match(
  e: Mail,
  candidates: Candidate[],
  threads: string[],
): { jobId?: string; lead?: string } {
  if (e.review) return {}
  const social = ['invitation', 'accepted', 'message'].includes(e.kind)
  const possible = social
    ? candidates
    : candidates.filter((j) => !j.applied || j.applied <= e.receivedAt.slice(0, 10))
  if (social) {
    const found = possible.flatMap((j) =>
      j.contacts
        .filter((l) =>
          e.profile
            ? norm(l.id) === norm(e.profile)
            : !!norm(e.person) && norm(l.name) === norm(e.person),
        )
        .map((l) => ({ jobId: j.jobId, lead: l.id })),
    )
    return found.length === 1 ? found[0] : {}
  }
  const hits = possible.filter(
    (j) =>
      (!e.company || norm(e.company) === norm(j.company)) &&
      (!e.role || norm(e.role) === norm(j.role)),
  )
  if (e.reference || threads.length) {
    const ids = new Set([
      ...threads,
      ...candidates
        .filter((j) => e.reference && j.references.includes(e.reference))
        .map((j) => j.jobId),
    ])
    if (ids.size !== 1 || !hits.some((j) => ids.has(j.jobId))) return {}
    return { jobId: [...ids][0] }
  }
  return e.company && e.role && hits.length === 1 ? { jobId: hits[0].jobId } : {}
}
export async function attribute(db: Store, b: z.infer<typeof InboxBatch>) {
  if (!b.events.length || b.error) return b
  const { boards } = await queue(db)
  const rows = await db
    .selectFrom('jobApplierJobs as j')
    .innerJoin('jobApplierCompanies as c', 'j.companyId', 'c.companyId')
    .innerJoin('jobApplierApplications as a', 'a.jobId', 'j.jobId')
    .select(['j.jobId', 'j.title', 'a.dataJson', 'c.name'])
    .execute()
  const candidates: Candidate[] = []
  for (const row of rows) {
    const state = JobState.parse(JSON.parse(row.dataJson))
    if (
      state.hiddenFromTracker ||
      /withdrawn|rejected|closed|archived/i.test(state.status) ||
      !(
        state.applied ||
        state.completed.length ||
        state.requests.length ||
        ['Applied', ...interviewing].includes(state.status)
      )
    )
      continue
    const target = readJson<{ application?: string }>(
      join(applicationFolder(row.jobId, jobApplierPaths()), 'target.json'),
      {},
    )
    const refs =
      target.application
        ?.split(/[?#]/)[0]
        .split('/')
        .filter((s) => /^(?:\d{5,}|[0-9a-f-]{36})$/i.test(s)) ?? []
    candidates.push({
      jobId: row.jobId,
      company: row.name,
      role: row.title,
      applied: state.applied,
      references: [row.jobId, ...refs],
      contacts: boards[row.jobId]?.leads ?? [],
    })
  }
  const prior = await db
    .selectFrom(events)
    .select(['threadId', 'jobId'])
    .where('mailbox', '=', b.mailbox)
    .where(
      'threadId',
      'in',
      b.events.map((e) => e.threadId),
    )
    .execute()
  const mapped = [...b.events]
    .sort((a, c) => Date.parse(a.receivedAt) - Date.parse(c.receivedAt))
    .map((e) => {
      const linked = match(
        e,
        candidates,
        prior.filter((p) => p.threadId === e.threadId).flatMap((p) => (p.jobId ? [p.jobId] : [])),
      )
      if (linked.jobId && !linked.lead) prior.push({ threadId: e.threadId, jobId: linked.jobId })
      const person =
        candidates.find((j) => j.jobId === linked.jobId)?.contacts.find((l) => l.id === linked.lead)
          ?.name ?? e.person
      const summary =
        person && !e.summary.toLowerCase().includes(person.toLowerCase())
          ? (person + ' — ' + e.summary).slice(0, 280)
          : e.summary
      return { ...e, ...linked, summary }
    })
  return { ...b, events: mapped }
}
export async function runInboxWorker(
  db: Store,
  window: z.infer<typeof InboxBatch>,
  scan: (w: z.infer<typeof InboxBatch>) => Promise<Mail[]>,
) {
  let firstTimeout = false
  for (let attempt = 1; ; attempt++) {
    try {
      const events = await scan(window)
      if (!Array.isArray(events)) throw Error('response')
      return { ...window, events }
    } catch (error) {
      const reason = error instanceof Error ? error.message : ''
      // A tool may have run, so a scan stopped by one is not repeated.
      if (reason !== 'mailbox' && reason !== 'tool' && attempt === 1) {
        firstTimeout = reason === 'timeout'
        await db
          .insertInto(events)
          .values({
            eventKey: 'scan-retry:' + window.id,
            mailbox: window.mailbox,
            kind: 'inboxWarning',
            occurredAt: Date.now(),
            summary:
              reason === 'timeout'
                ? 'Gmail worker timed out. Retrying once with a fresh session.'
                : 'Gmail unavailable or no usable result. Retrying once with a fresh session.',
          })
          .onConflict((c) => c.column('eventKey').doNothing())
          .execute()
        continue
      }
      return {
        ...window,
        events: [],
        error:
          reason === 'timeout' && !firstTimeout
            ? 'retryTimeout'
            : ['connector', 'mailbox', 'timeout', 'response'].includes(reason)
              ? reason
              : 'incomplete',
      }
    }
  }
}

export async function commitMail(db: Store, b: z.infer<typeof AttributedBatch>) {
  if (!b.id) return { added: 0 }
  return db.transaction().execute(async (tx) => {
    const row = await tx
      .updateTable(inbox)
      .set({
        leaseId: null,
        leaseUntil: 0,
        lastError: b.error ?? null,
        ...(b.error ? {} : { cursorMs: b.end }),
      })
      .where('mailbox', '=', b.mailbox)
      .where('leaseId', '=', b.id)
      .where('leaseUntil', '>', Date.now())
      .returning('mailbox')
      .executeTakeFirst()
    if (!row) return { added: 0 }
    if (b.error) {
      await tx
        .insertInto(events)
        .values({
          eventKey: 'scan-failure:' + b.id,
          mailbox: b.mailbox,
          kind: 'inboxFailure',
          occurredAt: Date.now(),
          summary:
            b.error === 'retryTimeout'
              ? 'Gmail retry timed out. The previous checkpoint is intact.'
              : b.error === 'timeout'
                ? 'Gmail scan failed after two timeouts. The previous checkpoint is intact.'
                : b.error === 'response'
                  ? 'Gmail worker returned no usable result. The previous checkpoint is intact.'
                  : b.error === 'connector'
                    ? 'Gmail unavailable after two attempts. Check the Gmail connection in Codex and retry Check email.'
                    : b.error === 'mailbox'
                      ? 'Gmail scan blocked. The connected account differs from the configured mailbox.'
                      : 'Gmail scan incomplete. Check Codex and Gmail access. The previous checkpoint is intact.',
        })
        .onConflict((c) => c.column('eventKey').doNothing())
        .execute()
      return { added: 0 }
    }
    let added = 0
    for (const e of b.events) {
      const occurredAt = Date.parse(e.receivedAt)
      if (occurredAt < b.start || occurredAt >= b.end) throw Error('Invalid event time')
      const eventKey = digest(
        JSON.stringify([
          b.mailbox,
          e.messageId,
          e.kind,
          e.lead || norm(e.person) || norm(e.profile),
        ]),
      )
      const inserted = await tx
        .insertInto(events)
        .values({
          eventKey,
          mailbox: b.mailbox,
          messageId: e.messageId,
          threadId: e.threadId,
          jobId: e.jobId ?? null,
          contact: e.lead ?? null,
          kind: e.kind,
          summary: e.summary,
          occurredAt,
        })
        .onConflict((c) => c.column('eventKey').doNothing())
        .returning('sequence')
        .executeTakeFirst()
      if (!inserted) continue
      added++
      if (!e.jobId || !['interview', 'offer', 'rejection'].includes(e.kind)) continue
      const app = await tx
        .selectFrom('jobApplierApplications')
        .selectAll()
        .where('jobId', '=', e.jobId)
        .executeTakeFirstOrThrow()
      const state = JobState.parse(JSON.parse(app.dataJson))
      if (state.hiddenFromTracker) continue
      const newer = await tx
        .selectFrom(events)
        .select('sequence')
        .where('jobId', '=', e.jobId)
        .where('occurredAt', '>', occurredAt)
        .where('kind', 'in', ['interview', 'offer', 'rejection'])
        .executeTakeFirst()
      if (newer) continue
      const kind =
        e.kind === 'interview' ? 'interview_requested' : e.kind === 'offer' ? 'offer' : 'rejection'
      const status = statusFromMail(state, { kind, at: occurredAt })
      if (!status) continue
      state.status = status
      state.statusSetAt = occurredAt
      await tx
        .updateTable('jobApplierApplications')
        .set({ dataJson: JSON.stringify(state), version: app.version + 1 })
        .where('jobId', '=', e.jobId)
        .execute()
    }
    return { added }
  })
}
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

export async function feed(db: Store, input: z.infer<typeof FeedInput>, config = settings()) {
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
  const cursor = await db
    .selectFrom(subs)
    .select('lastSequence')
    .where('sessionId', '=', sessionId)
    .executeTakeFirst()
  const state = mailbox
    ? await db.selectFrom(inbox).selectAll().where('mailbox', '=', mailbox).executeTakeFirst()
    : undefined
  const rows = await db
    .selectFrom(events)
    .selectAll()
    .where('sequence', '>', cursor?.lastSequence ?? 0)
    .where((eb) => eb.or([eb('mailbox', 'is', null), eb('mailbox', '=', mailbox ?? '')]))
    .orderBy('sequence')
    .limit(30)
    .execute()
  return {
    configured: !!mailbox,
    enabled,
    busy: (state?.leaseUntil ?? 0) > Date.now(),
    lastCheck: state?.cursorMs ?? 0,
    error: state?.lastError ?? null,
    events: rows.map(
      ({ sequence, jobId, kind, summary, occurredAt, messageId, contact, mailbox: account }) => ({
        sequence,
        jobId,
        kind,
        summary,
        occurredAt,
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
      }),
    ),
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
      // Setup shows its own checks where the person started them.
      if (r.workflow === 'checkAssistant') continue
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
