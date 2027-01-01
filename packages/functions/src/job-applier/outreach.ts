import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { Insertable, Kysely, Selectable } from 'kysely'
import { z } from 'zod'
import type { DB } from '#job-db/schema.gen.js'
import { companyIdFor } from './companies.js'
import type { GoogleSheetsGateway } from './google-sheets.js'
import { jobApplierPaths, readJson } from './storage.js'
import { defaultApprovalSeconds } from '../lib/outreach-approval.js'
import { readTracker } from './tracker.js'
import { trackedJob } from './tracked-jobs.js'
import type { SearchResult } from './outreach-search.js'
import { draftSources, keepReason, writtenByHand } from '../learning/approved-messages.js'
import { invitationLimit } from './outreach.schemas.js'
import type {
  OutreachCaps,
  OutreachCheckpoint,
  OutreachInput,
  OutreachLead,
  OutreachTicket,
} from './outreach.schemas.js'

export type Store = Kysely<DB>
export type Lead = z.infer<typeof OutreachLead>
export type Board = {
  leads: Lead[]
  account?: string
  checked?: number
  search?: 'find' | 'monitor'
  searchRun?: string
  error?: string
  attempt?: number
}
export type Services = { kysely: Store; catalogSheets: GoogleSheetsGateway }
type Job = Awaited<ReturnType<typeof readTracker>>['jobs'][number]
/** `run` names the job being searched by the workflow run that has the browser. */
export type Queue = { boards: Record<string, Board>; run?: { jobId: string } }
type LeadRow = Selectable<DB['jobApplierOutreachLeads']>
type BoardRow = Selectable<DB['jobApplierOutreachBoards']>

const boardTable = 'jobApplierOutreachBoards'
const leadTable = 'jobApplierOutreachLeads'
const stateTable = 'jobApplierOutreachState'
/** The file from before the database gives the end of this window instead of the approval. */
const savedWindow = 15_000

/** A board's error when its approved message could not be sent and nothing had begun. */
export const unsent = 'unsent'
/**
 * A board's error when the assistant stopped at one of its people and said why. It names the
 * person, because the others on the board were not looked at.
 */
const Stop = z.object({
  stopped: z.string(),
  why: z.string(),
  /** Why a later look at LinkedIn failed. It must not take the place of the reason. */
  check: z.string().optional(),
})
export const stopAt = (id: string, why: string, check?: string) =>
  JSON.stringify({ stopped: id, why: why.replace(/\s+/g, ' ').trim().slice(0, 200), check })
export const stopOf = (error?: string | null) =>
  error?.startsWith('{') ? Stop.safeParse(JSON.parse(error)).data : undefined

export const active = (job?: Job) =>
  job && !job.hiddenFromTracker && !/withdrawn|rejected|closed|archived/i.test(job.status)
export const submitted = (job?: Job) => !!job?.applied || job?.status === 'Applied'
export const jobs = async (s: Services) => (await readTracker(s.kysely, s.catalogSheets)).jobs
const reserved = ['sent', 'sending', 'uncertain', 'queued', 'replied'] as const
/** Nobody is looked for who has answered, or whose message is being sent right now. */
export const watchedStates = ['draft', 'blocked', 'queued', 'sent', 'uncertain'] as const
const isReserved = (l: Lead) => reserved.some((state) => state === l.state)

/** Use the caller's transaction when there is one. SQLite would wait on itself otherwise. */
export const inTransaction = <T>(db: Store, fn: (tx: Store) => Promise<T>) =>
  db.isTransaction ? fn(db) : db.transaction().execute(fn)

const lead = (r: LeadRow): Lead => ({
  id: r.profile,
  name: r.name,
  role: r.role,
  mutuals: r.mutuals,
  mutualProfiles: r.mutualProfilesJson ? JSON.parse(r.mutualProfilesJson) : undefined,
  connection: r.connection as Lead['connection'],
  state: r.state as Lead['state'],
  revision: r.revision,
  text: r.text,
  reply: r.reply ?? undefined,
  replyDetectedAt: r.replyDetectedAt ?? undefined,
  photo: r.photo ?? undefined,
  context: r.context ?? undefined,
  sentAt: r.sentAt ?? undefined,
  sentAtApproximate: r.sentAtApproximate === null ? undefined : !!r.sentAtApproximate,
  claimedAt: r.claimedAt ?? undefined,
  thread: r.thread ?? undefined,
  invite: r.invite === null ? undefined : !!r.invite,
  verifiedRevision: r.verifiedRevision ?? undefined,
  about: r.about ?? undefined,
  draft: r.draft ?? undefined,
  draftFrom: r.draftFrom ?? undefined,
  reason: r.changeReason ?? undefined,
  company: r.company ?? undefined,
  relation: (r.companyRelation as Lead['relation'] | null) ?? undefined,
  source: r.companySource ? JSON.parse(r.companySource) : undefined,
})
const flag = (value?: boolean) => (value === undefined ? null : Number(value))
const columns = (l: Lead) => ({
  name: l.name,
  role: l.role,
  mutuals: l.mutuals ?? null,
  mutualProfilesJson: l.mutualProfiles ? JSON.stringify(l.mutualProfiles) : null,
  connection: l.connection,
  state: l.state,
  revision: l.revision,
  text: l.text,
  reply: l.reply ?? null,
  replyDetectedAt: l.replyDetectedAt ?? null,
  photo: l.photo ?? null,
  context: l.context ?? null,
  sentAt: l.sentAt ?? null,
  sentAtApproximate: flag(l.sentAtApproximate),
  claimedAt: l.claimedAt ?? null,
  thread: l.thread ?? null,
  invite: flag(l.invite),
  verifiedRevision: l.verifiedRevision ?? null,
  about: l.about ?? null,
  draft: l.draft ?? null,
  draftFrom: l.draftFrom ?? null,
  changeReason: l.reason || null,
  company: l.company ?? null,
  companyRelation: l.relation ?? null,
  companySource: l.source ? JSON.stringify(l.source) : null,
})
/**
 * A person as an assistant is told of them: the full title, where they work, and how that belongs
 * to the employer. All three are facts about them, never a check of whom to write to.
 */
export function contactOf(l: Lead, employer: string) {
  const { role: title, company, relation, source } = l
  return {
    title,
    ...(company && { company }),
    ...(company &&
      relation !== 'same' && {
        companyRelation:
          relation === 'part' ? `part of ${employer}` : `relation to ${employer} not known`,
        relationSource: source && `${source.from}: ${source.quote}`,
      }),
  }
}
const board = (r: BoardRow, leads: Lead[]): Board => ({
  leads,
  account: r.account ?? undefined,
  checked: r.checkedAt ?? undefined,
  attempt: r.attemptedAt ?? undefined,
  search: (r.search as Board['search'] | null) ?? undefined,
  searchRun: r.searchRun ?? undefined,
  error: r.error ?? undefined,
})
const boardColumns = (b: Board) => ({
  account: b.account ?? null,
  checkedAt: b.checked ?? null,
  attemptedAt: b.attempt ?? null,
  search: b.search ?? null,
  searchRun: b.searchRun ?? null,
  error: b.error ?? null,
})

type SavedQueue = { boards: Record<string, Board>; deadline?: number }
/**
 * Bring the old queue file into the database once. The marker row and every lead land in one
 * transaction, so an interrupted import leaves nothing behind. The file stays as a backup.
 * Every read and write below comes through here first.
 */
export async function importQueue(db: Store) {
  const done = await db.selectFrom(stateTable).select('id').where('id', '=', 1).executeTakeFirst()
  if (done) return
  await inTransaction(db, async (tx) => {
    const first = await tx
      .insertInto(stateTable)
      .values({ id: 1, importedAt: Date.now() })
      .onConflict((c) => c.column('id').doNothing())
      .returning('id')
      .executeTakeFirst()
    if (!first) return
    const saved = readJson<SavedQueue>(join(jobApplierPaths().local, 'outreach', 'queue.json'), {
      boards: {},
    })
    const boards = Object.entries(saved.boards)
    if (!boards.length) return
    await tx
      .insertInto(boardTable)
      .values(boards.map(([jobId, b]) => ({ jobId, ...boardColumns(b) })))
      .execute()
    // Old boards may name one person twice. Whoever was really contacted holds them.
    const held = new Set<string>()
    const rows: Insertable<DB['jobApplierOutreachLeads']>[] = []
    const all = boards.flatMap(([jobId, b]) =>
      b.leads.map((l, position) => ({ jobId, l, position })),
    )
    for (const { jobId, l, position } of [...all].sort(
      (a, b) => Number(a.l.state === 'queued') - Number(b.l.state === 'queued'),
    )) {
      const free = !held.has(l.id)
      const holds = isReserved(l) && free
      if (holds) held.add(l.id)
      rows.push({
        jobId,
        position,
        profile: l.id,
        ...columns({
          ...l,
          // The app that was sending has gone, so nobody can say whether this message left.
          state:
            l.state === 'sending'
              ? 'uncertain'
              : l.state === 'queued' && !free
                ? 'blocked'
                : l.state,
        }),
        reservedProfile: holds ? l.id : null,
        approvedAt: l.state === 'queued' ? Math.max(0, (saved.deadline ?? 0) - savedWindow) : null,
      })
    }
    for (const row of rows) await tx.insertInto(leadTable).values(row).execute()
  })
}

/** Every board, in the shape other parts of the app read. */
export async function queue(db: Store): Promise<Queue> {
  await importQueue(db)
  const [boardRows, leadRows, session] = await Promise.all([
    db.selectFrom(boardTable).selectAll().execute(),
    db.selectFrom(leadTable).selectAll().orderBy('position').execute(),
    db.selectFrom(stateTable).select('browserRun').where('id', '=', 1).executeTakeFirst(),
  ])
  const boards: Queue['boards'] = Object.fromEntries(boardRows.map((r) => [r.jobId, board(r, [])]))
  for (const r of leadRows) boards[r.jobId]?.leads.push(lead(r))
  const searching = boardRows.find((r) => r.searchRun && r.searchRun === session?.browserRun)
  return { boards, run: searching && { jobId: searching.jobId } }
}

export async function loadBoard(db: Store, jobId: string): Promise<Board | undefined> {
  const row = await db
    .selectFrom(boardTable)
    .selectAll()
    .where('jobId', '=', jobId)
    .executeTakeFirst()
  if (!row) return
  const rows = await db
    .selectFrom(leadTable)
    .selectAll()
    .where('jobId', '=', jobId)
    .orderBy('position')
    .execute()
  return board(row, rows.map(lead))
}
export async function saveBoard(db: Store, jobId: string, b: Board) {
  const values = boardColumns(b)
  await db
    .insertInto(boardTable)
    .values({ jobId, ...values })
    .onConflict((c) => c.column('jobId').doUpdateSet(values))
    .execute()
}
/** The lead and the run it belongs to, by the exact revision that was approved. */
export async function loadLead(db: Store, jobId: string, id: string, revision?: string) {
  const row = await db
    .selectFrom(leadTable)
    .selectAll()
    .where('jobId', '=', jobId)
    .where('profile', '=', id)
    .$if(revision !== undefined, (q) => q.where('revision', '=', revision!))
    .executeTakeFirst()
  return row && { lead: lead(row), runId: row.runId ?? undefined }
}
type Approval = { approvedAt?: number | null; runId?: string | null; reservedProfile?: string }
/** Save over exactly the version that was read. Anything newer wins. */
export async function saveLead(
  db: Store,
  jobId: string,
  prior: Pick<Lead, 'id' | 'state' | 'revision'>,
  next: Lead,
  approval: Approval = {},
) {
  const { numUpdatedRows } = await db
    .updateTable(leadTable)
    .set({
      ...columns(next),
      ...approval,
      ...(next.state === 'queued' && { reservedProfile: next.id }),
      ...(!isReserved(next) && { reservedProfile: null, approvedAt: null, runId: null }),
    })
    .where('jobId', '=', jobId)
    .where('profile', '=', prior.id)
    .where('state', '=', prior.state)
    .where('revision', '=', prior.revision)
    .executeTakeFirst()
  if (numUpdatedRows !== 1n) throw Error('Refresh this lead')
}
/** A person found by a search. New leads are drafts, so they hold nobody. */
export async function addLead(db: Store, jobId: string, position: number, l: Lead) {
  await db
    .insertInto(leadTable)
    .values({ jobId, position, profile: l.id, ...columns(l) })
    .execute()
}
/** People from this list who already hold a message on another application. */
export async function contactedElsewhere(db: Store, jobId: string, ids: string[]) {
  if (!ids.length) return new Set<string>()
  const rows = await db
    .selectFrom(leadTable)
    .select('profile')
    .where('jobId', '!=', jobId)
    .where('profile', 'in', ids)
    .where('state', 'in', [...reserved])
    .execute()
  // And those the person wrote to outside the app, of whom no lead may say so.
  const byHand = await writtenByHand(db, jobId, ids)
  return new Set([...rows.map((r) => r.profile), ...byHand])
}

type LeadInput = z.infer<typeof OutreachInput>
/** Apply one edit, cancellation or approval to a lead. The caller saves it. */
export function change(b: Board, input: LeadInput, applied: boolean, duplicate = false) {
  const { id, revision, action, text } = input
  const l = b.leads.find((x) => x.id === id)
  if (!l || l.revision !== revision) throw Error('Refresh this lead')
  if (action === 'wentOut' || action === 'didNot') {
    // Only the person's answer ends an unknown outcome, and it does so once.
    if (l.state !== 'uncertain') throw Error('Already processed')
    if (action === 'wentOut') {
      l.state = 'sent'
      l.sentAt = l.claimedAt ?? Date.now()
      l.sentAtApproximate = true
      if (l.connection === 'none') l.connection = 'pending'
    } else {
      // A draft again: nothing goes out until the person approves it once more.
      l.state = 'draft'
      delete l.claimedAt
      delete l.invite
    }
    delete l.verifiedRevision
    l.revision = randomUUID()
    return l
  }
  if (isReserved(l) && l.state !== 'queued') throw Error('Already processed')
  if (action === 'approve') {
    if (
      !applied ||
      !b.account ||
      // A blocked message was certainly not sent, so the person may approve it again.
      !['draft', 'blocked'].includes(l.state) ||
      l.connection === 'pending' ||
      duplicate ||
      l.text !== text ||
      !text.trim() ||
      /\[\[|\]\]/.test(text) ||
      text.length > (l.connection === 'none' ? invitationLimit : 6000)
    )
      throw Error('Review draft')
    l.state = 'queued'
  } else if (
    (action === 'cancel' && l.state === 'queued') ||
    (action === 'edit' && text !== undefined)
  ) {
    if (action === 'edit') {
      l.text = text!
      if (input.drafted) Object.assign(l, { draft: text, draftFrom: undefined })
    }
    if (l.state !== 'blocked') l.state = 'draft'
  } else throw Error('Invalid action')
  l.revision = randomUUID()
  return l
}
export function merge(b: Board, result: SearchResult) {
  if (b.account && b.account !== result.account) throw Error('account')
  b.account = result.account
  for (const x of result.leads) {
    const prior = b.leads.find((l) => l.id === x.id)
    const people = new Map(prior?.mutualProfiles?.map((person) => [person.id, person]))
    const observed = new Set<string>()
    for (const person of x.mutualProfiles ?? []) {
      if (person.id === x.id || person.id === result.account) continue
      observed.add(person.id)
      people.set(person.id, { ...person, photo: people.get(person.id)?.photo })
    }
    const total = x.mutuals ?? prior?.mutuals ?? null
    // A partial refresh may omit verified profiles. Drop stale entries if the total shrank.
    const profiles = [...people.values()]
      .filter((person) => total === null || people.size <= total || observed.has(person.id))
      .slice(0, total ?? people.size)
    const connections = { mutuals: total ?? (profiles.length || null), mutualProfiles: profiles }
    if (!prior) {
      b.leads.push({
        ...x,
        ...connections,
        reply: undefined,
        photo: undefined,
        // The draft is written afterwards, without the browser (`outreach-draft.ts`).
        text: '',
        state: 'draft',
        revision: randomUUID(),
      })
      continue
    }
    if (
      prior.role !== x.role ||
      prior.name !== x.name ||
      prior.connection !== x.connection ||
      prior.state === 'blocked'
    ) {
      if (['draft', 'queued', 'blocked'].includes(prior.state)) prior.state = 'draft'
      prior.revision = randomUUID()
    }
    // Another title can name another company, so it is read again.
    if (prior.role !== x.role)
      Object.assign(prior, { company: undefined, relation: undefined, source: undefined })
    Object.assign(prior, {
      role: x.role,
      name: x.name,
      connection: x.connection,
      about: x.about ?? prior.about,
      ...connections,
    })
    if (x.reply && prior.state === 'sent') {
      prior.reply = x.reply
      prior.replyDetectedAt = Date.now()
      prior.state = 'replied'
    }
  }
  b.checked = Date.now()
}

/** Show a search as pending until its run is done. A search already under way stays its own. */
export async function beginSearch(db: Store, jobId: string, runId: string) {
  await inTransaction(db, async (tx) => {
    const b = (await loadBoard(tx, jobId)) ?? { leads: [] }
    if (b.search) return
    await saveBoard(tx, jobId, { ...b, search: 'find', searchRun: runId, error: undefined })
  })
}
async function changeLead(db: Store, input: LeadInput, applied: boolean, approval?: Approval) {
  const { jobId, id, revision } = input
  const b = (await loadBoard(db, jobId)) ?? { leads: [] }
  const prior = b.leads.find((l) => l.id === id)
  const before = prior && { id: prior.id, state: prior.state, revision: prior.revision }
  if (input.action === 'photo') {
    if (!before || before.revision !== revision) throw Error('Refresh this lead')
    await db.updateTable(leadTable).set({ photo: '' }).where('profile', '=', before.id).execute()
    return
  }
  const elsewhere = await contactedElsewhere(db, jobId, id ? [id] : [])
  const next = change(b, input, applied, elsewhere.size > 0)
  // An approval is first checked without a run, so a refused one starts nothing.
  if (input.action === 'approve' && !approval) return next
  await saveLead(db, jobId, before!, next, approval)
  if (input.action === 'approve')
    await db
      .updateTable(boardTable)
      .set({ error: null })
      .where('jobId', '=', jobId)
      .where((e) => e.or([e('error', '=', unsent), e('error', 'like', '{%')]))
      .execute()
  return next
}

/**
 * Keeps why the person changed a message, here and with the approved note. The revision stays: the
 * text is the same, so an approval and what is being typed are not disturbed.
 */
async function saveReason(db: Store, { jobId, id, reason }: LeadInput) {
  const found = id && reason !== undefined ? await loadLead(db, jobId, id) : undefined
  if (!found) throw Error('Refresh this lead')
  const changeReason = reason!.replace(/\s+/gu, ' ').trim() || null
  await db
    .updateTable(leadTable)
    .set({ changeReason })
    .where('jobId', '=', jobId)
    .where('profile', '=', found.lead.id)
    .execute()
  await keepReason(db, found.lead, changeReason)
}

const dayStart = (now: number) => new Date(now).setHours(0, 0, 0, 0)
export const sendKind = (l: { connection: string }) =>
  l.connection === 'none' ? ('invitations' as const) : ('messages' as const)
/**
 * Today's sends against the person's limits, by the local day. A send that is under way or
 * whose outcome is unknown counts, because it may have gone out.
 */
export async function sendsToday(db: Store, now = Date.now()) {
  const [caps, rows] = await Promise.all([
    db
      .selectFrom(stateTable)
      .select(['invitationCap', 'messageCap'])
      .where('id', '=', 1)
      .executeTakeFirst(),
    db
      .selectFrom(leadTable)
      .select(['invite', 'connection'])
      .where('state', 'in', ['sending', 'uncertain', 'sent', 'replied'])
      .where((eb) => eb.fn.coalesce('claimedAt', 'sentAt'), '>=', dayStart(now))
      .execute(),
  ])
  const invitations = rows.filter((r) => r.invite ?? r.connection !== 'connected').length
  return {
    invitations: { sent: invitations, cap: caps?.invitationCap ?? 20 },
    messages: { sent: rows.length - invitations, cap: caps?.messageCap ?? 20 },
  }
}
/** Change the daily limits. A raised limit is used by the next scheduled check. */
export async function saveCaps(db: Store, caps: z.infer<typeof OutreachCaps>) {
  await importQueue(db)
  const values = { invitationCap: caps.invitations, messageCap: caps.messages }
  if (caps.invitations !== undefined || caps.messages !== undefined)
    await db.updateTable(stateTable).set(values).where('id', '=', 1).execute()
  return sendsToday(db)
}
export type Start = (start: {
  input: z.infer<typeof OutreachTicket>
  key: string
}) => Promise<{ runId: string; started: boolean }>
/**
 * A run starts before the approval or search that names it is saved. A crash between the two
 * leaves a run with nothing to do, never an approved message that no run knows about.
 */
export async function outreach(
  s: Services,
  input: LeadInput,
  start: Start,
  approvalSeconds = defaultApprovalSeconds,
) {
  const db = s.kysely
  const { jobId, action } = input
  await importQueue(db)
  // An unknown outcome is settled whatever became of the application.
  if (action === 'wentOut' || action === 'didNot')
    await inTransaction(db, (tx) => changeLead(tx, input, false))
  else if (action === 'reason') await inTransaction(db, (tx) => saveReason(tx, input))
  else if (action !== 'read') {
    const job = (await jobs(s)).find((j) => j.id === jobId)
    if (!job || !active(job)) throw Error('Inactive application')
    if (action === 'find') {
      const run = await start({ input: { mode: 'find', jobId }, key: 'outreach-find:' + jobId })
      if (run.started) await beginSearch(db, jobId, run.runId)
    } else if (action === 'approve') {
      const checked = await changeLead(db, input, submitted(job))
      const today = (await sendsToday(db))[sendKind(checked!)]
      // At today's limit no send starts. The approval waits for the scheduled check tomorrow.
      const run =
        today.sent < today.cap &&
        (await start({
          input: { mode: 'send', approvalSeconds },
          key: 'outreach-send:' + input.revision,
        }))
      await inTransaction(db, (tx) =>
        changeLead(tx, input, submitted(job), {
          approvedAt: Date.now(),
          runId: run ? run.runId : undefined,
        }),
      )
    } else await inTransaction(db, (tx) => changeLead(tx, input, submitted(job)))
  }
  const b = await loadBoard(db, jobId)
  const leads = b?.leads ?? []
  const [updates, elsewhere, waiting, today] = await Promise.all([
    leads.length
      ? db
          .selectFrom('jobApplierEvents')
          .select(['contact', 'kind', 'occurredAt', 'summary'])
          .where('jobId', '=', jobId)
          .where('kind', 'in', ['accepted', 'message'])
          .orderBy('occurredAt', 'desc')
          .execute()
      : [],
    contactedElsewhere(
      db,
      jobId,
      leads.map((l) => l.id),
    ),
    lastApproval(db),
    sendsToday(db),
  ])
  const sources = await draftSources(
    db,
    await trackedJob(db, jobId),
    leads.filter((l) => l.state === 'draft' || l.state === 'blocked'),
  )
  const stop = stopOf(b?.error)
  return {
    today,
    leads: leads.map((l) => {
      const mail = updates.filter((e) => e.contact === l.id && l.sentAt && e.occurredAt >= l.sentAt)
      return {
        ...l,
        companyId: l.company && l.relation !== 'same' ? companyIdFor(l.company) : undefined,
        duplicate: elsewhere.has(l.id),
        from: sources.get(l.id),
        stopped: stop?.stopped === l.id ? stop.why : undefined,
        mailUpdate: mail[0]?.summary,
        connection:
          l.state === 'sent' && mail.some((e) => e.kind === 'accepted')
            ? ('connected' as const)
            : l.connection,
      }
    }),
    invitationLimit,
    busy: !!b?.search,
    deadline: waiting ? waiting + approvalSeconds * 1000 : 0,
    checked: b?.checked,
    error: stop ? undefined : b?.error,
  }
}
/** The run that has the one LinkedIn browser session. */
export async function browserRun(db: Store) {
  const row = await db
    .selectFrom(stateTable)
    .select('browserRun')
    .where('id', '=', 1)
    .executeTakeFirst()
  return row?.browserRun ?? undefined
}
/** When the newest message still waiting to be sent was approved. */
export async function lastApproval(db: Store) {
  const row = await db
    .selectFrom(leadTable)
    .select((eb) => eb.fn.max('approvedAt').as('at'))
    .where('state', '=', 'queued')
    .executeTakeFirst()
  return row?.at ?? 0
}
export function routeOutreach(
  l: Lead,
  args: Pick<
    z.infer<typeof OutreachCheckpoint>,
    'relationship' | 'surface' | 'action' | 'entry' | 'observedText'
  >,
) {
  const { relationship, surface, action } = args
  const invite = l.connection === 'none'
  const expected = invite
    ? action !== 'sent'
      ? 'invitation-note'
      : 'pending-invitation'
    : action !== 'sent'
      ? 'direct-chat'
      : 'sent-chat'
  const matches = invite
    ? relationship === 'second' || relationship === 'third'
    : l.connection === 'connected' && relationship === 'first'
  const correctEntry = invite
    ? args.entry === 'more-connect' || args.entry === 'header-connect'
    : args.entry === 'first-degree-chat'
  if (!correctEntry || !matches || surface !== expected) return { stop: true }
  if (action === 'claim' && l.state === 'queued') {
    delete l.verifiedRevision
    l.state = 'sending'
    l.claimedAt = Date.now()
    l.invite = invite
    return {
      text: l.text,
      sendAllowed: false,
      channel: invite
        ? 'Connect → Add a note → Send invitation only'
        : 'Direct message to existing first-degree connection only',
    }
  }
  if (l.state !== 'sending' || l.invite !== invite) return { stop: true }
  if (action === 'verify' && !l.verifiedRevision) {
    if (args.observedText !== l.text) {
      l.state = 'uncertain'
      return { stop: true, sendAllowed: false }
    }
    l.verifiedRevision = l.revision
    return { sendAllowed: true }
  }
  if (action === 'sent' && l.verifiedRevision === l.revision) {
    delete l.verifiedRevision
    l.state = 'sent'
    l.sentAt = Date.now()
    if (invite) l.connection = 'pending'
    return { saved: true }
  }
  return { stop: true }
}
