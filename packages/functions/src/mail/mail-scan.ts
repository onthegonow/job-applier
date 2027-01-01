import type { Kysely } from 'kysely'
import type { DB } from '#job-db/schema.gen.js'
import { BadRequestError } from '#pikku/error'
import { clientNote, postedForOf } from '../employers/posted-for.js'
import { digest } from '../job-applier/storage.js'
import { contactOf, queue } from '../job-applier/outreach.js'
import { JobState } from '../job-applier/tracker.schemas.js'
import type { Provider } from '../providers/contract.js'
import {
  clearTask,
  collectTask,
  pinnedProvider,
  providerFor,
  startTask,
} from '../providers/registry.js'
import { taskQueue } from '../providers/task-queue.js'
import {
  checkDecision,
  mailPrompt,
  MailAnswer,
  quoted,
  readLimit,
  supplyLimit,
  type Application,
  type Filing,
} from './mail-decision.js'
import { gmailSource, sameMailbox, type Connectors, type Mail } from './mail-source.js'
import type { MailAsked, MailItem } from './mail.schemas.js'
import { saveMail } from './mail-store.js'
import { nextWindow, windowsLeft } from './windows.js'

type Store = Kysely<DB>
const inbox = 'jobApplierInbox'
const mails = 'jobApplierMail'
const events = 'jobApplierEvents'
// A turn or a worker reads at most `readLimit` messages in this time.
const deadlineMs = 20 * 60_000
// Turns beyond one for each day, for days with more mail than one task holds.
const spareTurns = 10
// About a quarter of what one request can carry.
const supplyCharacters = 250_000

/** Names a mailbox in run history, where its address does not belong. */
export const mailboxKey = (mailbox: string) => digest(mailbox.trim().toLowerCase())

export async function checkpoint(db: Store, mailbox: string) {
  return db.selectFrom(inbox).selectAll().where('mailbox', '=', mailbox).executeTakeFirst()
}
const cursorOf = (row: { cursorMs: number } | undefined) => row?.cursorMs || null

/** Fixes how far this check goes. Mail that arrives meanwhile waits for the next one. */
export async function openCheck(db: Store, mailbox: string, now = Date.now()) {
  const until = Math.floor(now / 1000) * 1000
  const row = await checkpoint(db, mailbox)
  const cursor = cursorOf(row)
  // Until its first window is read, a mailbox has never been checked, and this is its first read.
  const backfillUntil = cursor === null ? until : (row?.backfillUntil ?? null)
  const change = { lastAttempt: until, backfillUntil }
  await db
    .insertInto(inbox)
    .values({ mailbox, ...change })
    .onConflict((c) => c.column('mailbox').doUpdateSet(change))
    .execute()
  const windows = windowsLeft(cursor, until, backfillUntil)
  const turns = windows ? Array.from({ length: windows + spareTurns }, (_, i) => i + 1) : []
  return { mailbox: mailboxKey(mailbox), until, turns }
}

/** How far the time an assistant gives for a message may be from Gmail's. */
const drift = 60_000
/**
 * Messages already saved, or reported by a version that kept only events. A saved time can be off,
 * so those just outside count too: else one at the edge would be read again.
 */
async function knownIn(db: Store, mailbox: string, window: { start: number; end: number }) {
  const [start, end] = [window.start - drift, window.end + drift]
  const saved = await db
    .selectFrom(mails)
    .select(['messageId', 'sentAt'])
    .where('mailbox', '=', mailbox)
    .where('sentAt', '>=', start)
    .where('sentAt', '<', end)
    .execute()
  const reported = await db
    .selectFrom(events)
    .select(['messageId', 'occurredAt as sentAt'])
    .where('mailbox', '=', mailbox)
    .where('occurredAt', '>=', start)
    .where('occurredAt', '<', end)
    .where('messageId', 'is not', null)
    .execute()
  const ids = [...saved, ...reported].map((row) => row.messageId!)
  return { ids: [...new Set(ids)], saved: saved.length }
}

async function applications(db: Store): Promise<Application[]> {
  const { boards } = await queue(db)
  const rows = await db
    .selectFrom('jobApplierApplications as a')
    .leftJoin('jobApplierJobs as j', 'j.jobId', 'a.jobId')
    .leftJoin('jobApplierCompanies as c', 'c.companyId', 'j.companyId')
    .select(['a.jobId', 'a.dataJson', 'j.title', 'c.name'])
    .select(['j.postedForJson', 'j.postedForChoiceJson'])
    .orderBy('a.jobId')
    .execute()
  return rows.map((row) => {
    const state = JobState.parse(JSON.parse(row.dataJson))
    const client = postedForOf(row)
    return {
      jobId: row.jobId,
      company: row.name ?? '',
      ...(client && { postedFor: clientNote(row.name ?? '', client) }),
      role: row.title ?? '',
      status: state.status,
      applied: state.applied,
      hidden: !!state.hiddenFromTracker,
      recruiter: state.lead,
      contacts: (boards[row.jobId]?.leads ?? []).map((l) => ({
        id: l.id,
        name: l.name,
        ...contactOf(l, row.name ?? ''),
      })),
    }
  })
}

async function filings(db: Store, mailbox: string): Promise<Filing[]> {
  const rows = await db
    .selectFrom(mails)
    .select(['threadId', 'sender', 'jobId', 'filedBy'])
    .where('mailbox', '=', mailbox)
    .where('state', '=', 'filed')
    .orderBy('sentAt', 'desc')
    .limit(300)
    .execute()
  return rows.map((row) => ({ ...row, jobId: row.jobId!, filedBy: row.filedBy ?? 'app' }))
}

/** Set by an assistant whose connectors the app may call itself. */
export const connectorsOf = (provider: Provider) =>
  (provider as { connectors?: Connectors }).connectors

async function advance(db: Store, mailbox: string, cursorMs: number) {
  await db
    .updateTable(inbox)
    .set({ cursorMs, lastError: null })
    .where('mailbox', '=', mailbox)
    .execute()
}

/** Which of these messages are saved already, whatever time they were saved with. */
async function savedOf(db: Store, mailbox: string, ids: string[]) {
  const found = new Set<string>()
  for (let at = 0; at < ids.length; at += 500)
    for (const table of [mails, events] as const)
      for (const { messageId } of await db
        .selectFrom(table)
        .select('messageId')
        .where('mailbox', '=', mailbox)
        .where('messageId', 'in', ids.slice(at, at + 500))
        .execute())
        found.add(messageId!)
  return found
}

/**
 * Messages the app read itself: the oldest that fit in one request. One that cannot be read is
 * passed over, so that it never holds up the mail after it.
 */
async function supply(db: Store, connectors: Connectors, window: Window) {
  return connectors(async (session) => {
    const source = await gmailSource(session, window.mailbox)
    const listed = await source.list(window)
    const saved = await savedOf(db, window.mailbox, listed)
    const fresh = listed.filter((id) => !saved.has(id))
    const unread: string[] = []
    for (let at = 0; at < fresh.length; at += supplyLimit) {
      const read = await source.read(fresh.slice(at, at + supplyLimit))
      unread.push(...read.unread)
      if (!read.mail.length) continue
      let characters = 0
      const taken = read.mail.filter(
        ({ body }, i) => (characters += body.length) <= supplyCharacters || i === 0,
      )
      // Only the first ones in a row, so the rest are read next.
      const more = taken.length < read.mail.length || at + supplyLimit < fresh.length
      return { mail: taken, more, unread }
    }
    return { mail: [], more: false, unread }
  })
}
/** Tells the person once about each message whose text Gmail did not give. */
async function tellUnread(db: Store, { mailbox, start, end }: Window, ids: string[]) {
  const backfill = Number(end <= ((await checkpoint(db, mailbox))?.backfillUntil ?? 0))
  for (const id of ids)
    await db
      .insertInto(events)
      .values({
        eventKey: 'mail-withheld:' + mailboxKey(mailbox) + ':' + id,
        mailbox,
        kind: 'inboxWithheld',
        occurredAt: end,
        backfill,
        summary: `Gmail did not give the text of an email that arrived between ${when(start)} and ${when(end)}. Check it in Gmail yourself.`,
      })
      .onConflict((c) => c.column('eventKey').doNothing())
      .execute()
}
type Window = { mailbox: string; start: number; end: number }

/**
 * Gives the oldest unread mail to the assistant. Days in which the app finds nothing new are
 * passed over. The result holds IDs only.
 */
export async function askAboutMail(
  db: Store,
  mailbox: string,
  until: number,
  step: { invocationId: string; runId: string },
): Promise<MailAsked> {
  const taskId = step.invocationId
  const provider = await providerFor(db, 'connector.gmail.read', await pinnedProvider(db, taskId))
  const connectors = connectorsOf(provider)
  for (;;) {
    const row = await checkpoint(db, mailbox)
    const next = nextWindow(
      { cursorMs: cursorOf(row), backfillUntil: row?.backfillUntil ?? null },
      until,
    )
    if (!next) return { asked: false }
    const window = { mailbox, ...next }
    const { ids: known, saved } = await knownIn(db, mailbox, window)
    const supplied = connectors ? await supply(db, connectors, window) : null
    if (supplied) await tellUnread(db, window, supplied.unread)
    if (supplied && !supplied.mail.length) {
      await advance(db, mailbox, next.end)
      continue
    }
    const started = await startTask(
      db,
      {
        taskId,
        runId: step.runId,
        capability: supplied ? 'text' : 'connector.gmail.read',
        prompt: mailPrompt({
          window,
          applications: await applications(db),
          filings: await filings(db, mailbox),
          supplied: supplied?.mail ?? null,
          known,
        }),
        schema: MailAnswer,
        effort: 'medium',
        tools: [],
        deadlineMs,
        signal: new AbortController().signal,
      },
      provider.id,
    )
    return {
      asked: true,
      ...started,
      ...next,
      saved,
      ...(supplied && {
        supplied: supplied.mail.map((mail) => mail.messageId),
        more: supplied.more,
      }),
    }
  }
}

/** Throws unless the answer covers one mailbox and every message, once. */
export function requireWhole(
  answer: MailAnswer,
  mailbox: string,
  asked: Pick<MailAsked & { asked: true }, 'supplied'>,
) {
  if (!sameMailbox(answer.mailbox, mailbox)) throw Error('mailbox')
  const read = new Set(answer.read)
  const decided = new Set(answer.decisions.map((each) => each.messageId))
  const expected = asked.supplied ?? answer.read
  const whole =
    answer.complete &&
    read.size === answer.read.length &&
    decided.size === answer.decisions.length &&
    read.size === decided.size &&
    read.size === expected.length &&
    expected.every((id) => read.has(id) && decided.has(id))
  if (!whole || (!asked.supplied && read.size > readLimit)) throw Error('incomplete')
}

/** Files the checked decisions and moves the checkpoint, together. It can run twice. */
export async function saveDecisions(
  db: Store,
  mailbox: string,
  asked: MailAsked & { asked: true },
) {
  const answer = await collectTask(db, asked, MailAnswer)
  requireWhole(answer, mailbox, asked)
  // The text is fetched again, because it was never stored.
  let texts: Map<string, Mail> | null = null
  if (asked.supplied) {
    const connectors = connectorsOf(await providerFor(db, 'text', asked.provider))
    if (!connectors) throw Error('connector')
    const ids = asked.supplied
    texts = new Map(
      (
        await connectors(async (session) => (await gmailSource(session, mailbox)).read(ids))
      ).mail.map((mail) => [mail.messageId, mail]),
    )
  }
  const jobs = await applications(db)
  const jobIds = new Set(jobs.map((job) => job.jobId))
  const items = answer.decisions.map((decision): MailItem => {
    const mail = texts?.get(decision.messageId)
    if (texts && !mail) throw Error('incomplete')
    const text = mail ? mail.subject + '\n' + mail.body : null
    const { threadId, sentAt, sender, subject } = mail ?? {
      ...decision,
      sentAt: Date.parse(decision.sentAt),
    }
    // Some seconds either side, because Gmail searches in whole seconds.
    // The app listed supplied mail itself, so only a time that an assistant gave is checked.
    if (!mail && (sentAt < asked.start - drift || sentAt > asked.end + drift))
      throw Error('incomplete')
    const result = checkDecision(decision, jobIds, text)
    const jobId = result.state === 'filed' ? result.jobId : null
    const own = jobs.find((job) => job.jobId === jobId)?.contacts
    const about = result.state !== 'not-job'
    return {
      messageId: decision.messageId,
      threadId,
      sentAt,
      sender: sender.slice(0, 500),
      subject: subject.slice(0, 1000),
      direction: sender.toLowerCase().includes(mailbox.toLowerCase()) ? 'sent' : decision.direction,
      kind: about ? decision.kind : 'other',
      // Private mail keeps no description.
      summary: (about && decision.summary.trim().slice(0, 280)) || 'No summary.',
      jobId,
      candidates: result.state === 'review' ? result.candidates : [],
      state: about ? (result.state as 'filed' | 'review') : 'dismissed',
      movesForward:
        quoted(decision.movesForwardQuote, text) === false ? 'unclear' : decision.movesForward,
      quoteChecked: about && quoted(decision.matchQuote, text) === true,
      contact: own?.find((contact) => contact.id === decision.contact)?.id ?? null,
    }
  })
  const more = asked.supplied ? !!asked.more : answer.more
  return db.transaction().execute(async (tx) => {
    const backfill = asked.end <= ((await checkpoint(tx, mailbox))?.backfillUntil ?? 0)
    const { added } = await saveMail(tx, mailbox, items, { backfill })
    // Asking again would not open them, so the person is told and the check goes on.
    if (!more && answer.withheld)
      await tx
        .insertInto(events)
        .values({
          eventKey: 'mail-withheld:' + mailboxKey(mailbox) + ':' + asked.end,
          mailbox,
          kind: 'inboxWithheld',
          occurredAt: asked.end,
          backfill: Number(backfill),
          summary: `Gmail did not let the assistant open some emails (${answer.withheld}) that arrived between ${when(asked.start)} and ${when(asked.end)}. Check them in Gmail yourself.`,
        })
        .onConflict((c) => c.column('eventKey').doNothing())
        .execute()
    if (!more) await advance(tx, mailbox, asked.end)
    // Supplied mail is all decided by now. An assistant that reads must have found something new.
    else if (!asked.supplied && (await knownIn(tx, mailbox, asked)).saved <= asked.saved)
      throw Error('incomplete')
    return { added }
  })
}

const when = (ms: number) =>
  new Date(ms).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' })

const failures: Record<string, string> = {
  mailbox: 'The connected Gmail account is not the one in the settings.',
  connector: 'Gmail could not be read. Check its connection in the assistant.',
  format:
    'Gmail answered in a form that Job Applier does not know yet. Its connection is fine, so there is nothing to connect again.',
  unavailable: 'The assistant could not read Gmail. Check its connection in the assistant.',
  needs_user: 'The assistant needs you before it can read Gmail.',
  signed_out: 'Sign in to the assistant.',
  quota: 'The assistant’s usage limit is reached.',
  timeout: 'The assistant did not finish in time.',
  invalid_output: 'The assistant’s answer could not be used.',
  incomplete: 'The assistant did not read every message.',
}

/** Shows the failure once until it changes. The checkpoint stays where it was. */
export async function recordFailure(
  db: Store,
  mailbox: string | undefined,
  { runId, message }: { runId: string; message: string },
  now = Date.now(),
) {
  const tasks = await db
    .selectFrom('jobApplierAssistantTasks')
    .select(['taskId', 'provider'])
    .where('runId', '=', runId)
    .execute()
  // Before clearing, which changes when a task was last used.
  const code = (await taskQueue(db).ofRun(runId))?.errorCode
  // Another message could hold anything, so only a known reason is kept.
  const reason = Object.hasOwn(failures, message)
    ? message
    : code && Object.hasOwn(failures, code)
      ? code
      : 'incomplete'
  if (mailbox) {
    const previous = await checkpoint(db, mailbox)
    await db.transaction().execute(async (tx) => {
      await tx
        .insertInto(inbox)
        .values({ mailbox, lastAttempt: now, lastError: reason })
        .onConflict((c) => c.column('mailbox').doUpdateSet({ lastAttempt: now, lastError: reason }))
        .execute()
      if (previous?.lastError === reason) return
      await tx
        .insertInto(events)
        .values({
          eventKey: failedCheckKey(runId),
          mailbox,
          kind: 'inboxFailure',
          occurredAt: now,
          summary:
            'Email check did not finish. ' + failures[reason] + ' Nothing was lost. Check again.',
        })
        .onConflict((c) => c.column('eventKey').doNothing())
        .execute()
    })
  }
  for (const task of tasks) await clearTask(db, task)
}
export const failedCheckKey = (runId: string) => 'scan-failure:' + runId

export function sameMailboxAs(key: string, mailbox: string | undefined) {
  // The person changed the mailbox while this check was running.
  if (!mailbox || mailboxKey(mailbox) !== key) throw new BadRequestError('mailbox')
  return mailbox
}
