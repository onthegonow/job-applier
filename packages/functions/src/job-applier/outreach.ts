import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { z } from 'zod'
import type { SingletonServices } from '../application-types.js'
import { jobApplierPaths, lockedApplication, readJson, writeJson } from './storage.js'
import { readTracker } from './tracker.js'
import { readDraft } from './letters.js'
import { codexTurn, type Turn } from './codex-client.js'
import { discover } from './outreach-search.js'
import { invitationLimit } from './outreach.schemas.js'
import type { OutreachLead, OutreachInput, OutreachTicket } from './outreach.schemas.js'

type Lead = z.infer<typeof OutreachLead>
type Board = {
  leads: Lead[]
  account?: string
  checked?: number
  search?: 'find' | 'monitor'
  error?: string
  attempt?: number
}
type Services = Pick<SingletonServices, 'kysely' | 'catalogSheets'>
type Job = Awaited<ReturnType<typeof readTracker>>['jobs'][number]
export type Queue = {
  boards: Record<string, Board>
  deadline: number
  run?: { token: string; until: number; jobId?: string }
}
const folder = () => join(jobApplierPaths().local, 'outreach')
const file = () => join(folder(), 'queue.json')
export const queue = (): Queue => readJson(file(), { boards: {}, deadline: 0 })
async function transaction<T>(fn: (q: Queue) => T) {
  return lockedApplication(folder(), () => {
    const q = queue()
    const result = fn(q)
    writeJson(file(), q)
    return result
  })
}
const active = (job?: Job) =>
  job && !job.hiddenFromTracker && !/withdrawn|rejected|closed|archived/i.test(job.status)
const jobs = async (s: Services) => (await readTracker(s.kysely, s.catalogSheets)).jobs
const reserved = (l: Lead) =>
  ['sent', 'sending', 'uncertain', 'queued', 'replied'].includes(l.state)
function duplicate(q: Queue, l: Lead) {
  return Object.values(q.boards).some((b) =>
    b.leads.some((other) => other !== l && other.id === l.id && reserved(other)),
  )
}
export function change(q: Queue, input: z.infer<typeof OutreachInput>, applied: boolean) {
  const { jobId, id, revision, action, text } = input
  const board = (q.boards[jobId] ??= { leads: [] })
  if (action === 'find') {
    board.search = 'find'
    delete board.error
    return
  }
  const l = board.leads.find((x) => x.id === id)
  if (!l || l.revision !== revision) throw Error('Refresh this lead')
  if (action === 'photo') {
    for (const b of Object.values(q.boards)) for (const x of b.leads) if (x.id === id) x.photo = ''
    return
  }
  if (reserved(l) && l.state !== 'queued') throw Error('Already processed')
  if (action === 'approve') {
    if (
      !applied ||
      !board.account ||
      l.state !== 'draft' ||
      l.connection === 'pending' ||
      duplicate(q, l) ||
      l.text !== text ||
      !text.trim() ||
      /\[\[|\]\]/.test(text) ||
      text.length > (l.connection === 'none' ? invitationLimit : 6000)
    )
      throw Error('Review draft')
    l.state = 'queued'
    q.deadline = Date.now() + 15000
  } else if (
    (action === 'cancel' && l.state === 'queued') ||
    (action === 'edit' && text !== undefined)
  ) {
    if (action === 'edit') l.text = text!
    if (l.state !== 'blocked') l.state = 'draft'
  } else throw Error('Invalid action')
  l.revision = randomUUID()
}
export function merge(b: Board, result: Awaited<ReturnType<typeof discover>>) {
  if (b.account && b.account !== result.account) throw Error('account')
  b.account = result.account
  for (const x of result.leads) {
    const prior = b.leads.find((l) => l.id === x.id)
    const people = new Map(prior?.mutualProfiles?.map((person) => [person.id, person]))
    const observed = new Set<string>()
    for (const person of x.mutualProfiles ?? []) {
      if (person.id === x.id || person.id === result.account) continue
      observed.add(person.id)
      people.set(person.id, { ...person, photo: person.photo ?? people.get(person.id)?.photo })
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
        photo: x.photo ?? undefined,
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
    Object.assign(prior, {
      role: x.role,
      name: x.name,
      connection: x.connection,
      ...connections,
      photo: prior.photo ?? x.photo ?? undefined,
    })
    if (x.reply && prior.state === 'sent') {
      prior.reply = x.reply
      prior.replyDetectedAt = Date.now()
      prior.state = 'replied'
    }
  }
  b.checked = Date.now()
}
export async function outreach(s: Services, input: z.infer<typeof OutreachInput>) {
  const { jobId, action } = input
  if (action !== 'read') {
    const job = (await jobs(s)).find((j) => j.id === jobId)
    if (!job || !active(job)) throw Error('Inactive application')
    await transaction((q) => change(q, input, !!job.applied || job.status === 'Applied'))
  }
  const q = queue(),
    b = q.boards[jobId]
  const updates = b?.leads.length
    ? await s.kysely
        .selectFrom('jobApplierEvents')
        .select(['contact', 'kind', 'occurredAt', 'summary'])
        .where('jobId', '=', jobId)
        .where('kind', 'in', ['accepted', 'message'])
        .orderBy('occurredAt', 'desc')
        .execute()
    : []
  return {
    leads: (b?.leads ?? []).map((l) => {
      const mail = updates.filter((e) => e.contact === l.id && l.sentAt && e.occurredAt >= l.sentAt)
      return {
        ...l,
        duplicate: duplicate(q, l),
        mailUpdate: mail[0]?.summary,
        connection:
          l.state === 'sent' && mail.some((e) => e.kind === 'accepted')
            ? ('connected' as const)
            : l.connection,
      }
    }),
    invitationLimit,
    busy: !!b?.search || q.run?.jobId === jobId,
    deadline: q.deadline,
    checked: b?.checked,
    error: b?.error,
  }
}
const interval = 6 * 3600000
function monitorDue(b: Board) {
  return (
    b.leads.some((l) => l.state === 'sent') &&
    Math.max(b.attempt ?? 0, b.checked ?? 0) < Date.now() - interval
  )
}
export function due(q: Queue) {
  if (q.run) return q.run.until < Date.now()
  return Object.values(q.boards).some(
    (b) =>
      b.search ||
      monitorDue(b) ||
      (q.deadline <= Date.now() && b.leads.some((l) => l.state === 'queued')),
  )
}
type Checkpoint = Parameters<NonNullable<Turn['checkpoint']>>[0]
export function routeOutreach(
  l: Lead,
  args: Pick<Checkpoint, 'relationship' | 'surface' | 'action' | 'entry' | 'observedText'>,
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
export async function processOutreach(s: Services, mode: z.infer<typeof OutreachTicket>['mode']) {
  const list = await jobs(s),
    token = randomUUID()
  const jobFor = (id: string) => list.find((j) => j.id === id)
  const work = await transaction((q) => {
    if (!due(q)) return
    if (q.run) {
      for (const b of Object.values(q.boards))
        for (const l of b.leads) if (l.state === 'sending') l.state = 'uncertain'
      delete q.run
    }
    const targets = []
    let search: string | undefined
    for (const [id, b] of Object.entries(q.boards)) {
      const job = jobFor(id)
      if (!active(job)) {
        delete b.search
        b.attempt = Date.now()
      } else if (mode !== 'send' && !search && (b.search || (mode === 'recover' && monitorDue(b))))
        search = id
      if (mode === 'find') continue
      for (const l of b.leads)
        if (l.state === 'queued' && q.deadline <= Date.now()) {
          if (!active(job) || (!job?.applied && job?.status !== 'Applied')) {
            l.state = 'blocked'
            continue
          }
          targets.push({
            jobId: id,
            id: l.id,
            revision: l.revision,
            name: l.name,
            role: l.role,
            connection: l.connection,
            approvedChannel:
              l.connection === 'none' ? 'INVITATION WITH NOTE ONLY' : 'FIRST-DEGREE CHAT ONLY',
            company: job.company,
            account: b.account,
          })
        }
    }
    if (!targets.length && !search) return
    const jobId = targets.length ? undefined : search
    q.run = { token, jobId, until: Date.now() + 360000 }
    return { targets, jobId }
  })
  if (!work) return { processed: false }
  const { jobId, targets } = work
  const verify = async () => {
    if (queue().run?.token !== token) throw Error('expired')
  }
  try {
    if (jobId) {
      const b = queue().boards[jobId],
        j = jobFor(jobId)!
      const result = await discover(
        {
          company: j.company,
          title: j.title,
          applied: j.applied,
          lead: j.lead,
          profile: j.profile,
          background: readDraft(jobId, jobApplierPaths()).current?.text,
          existing: b.leads
            .filter((l) => b.search || l.state === 'sent')
            .map((l) => ({
              id: l.id,
              name: l.name,
              role: l.role,
              invitation: l.invite,
              needsPhoto: l.photo === undefined,
              mutualProfiles: l.mutualProfiles?.map(({ id, name, photo }) => ({
                id,
                name,
                needsPhoto: !photo,
              })),
              sent: l.sentAt ? l.text : undefined,
              thread: l.thread,
            })),
        },
        token,
        verify,
        !b.search,
      )
      await transaction((q) => {
        if (q.run?.token !== token) return
        const board = q.boards[jobId]
        merge(board, result)
        board.error = result.leads.length ? undefined : 'empty'
      })
    } else {
      await codexTurn({
        name: 'Job Applier · Approved outreach',
        root: jobApplierPaths().root,
        requestId: token,
        signal: new AbortController().signal,
        ready: verify,
        verifyBrowserTask: verify,
        prompt:
          `Browser task. Only process supplied recipients. Verify exact signed-in account URL, profile, name, current company and role. Check the LIVE degree on the profile FIRST. A Message button does not mean you are connected. Stop on account mismatch or restrictions. Skip prior outreach, new messages, pending invitations, unknown or changed relationships. Never use InMail, Sales Navigator, paid messaging, or Send profile in a message.
Read the degree badge beside the recipient's name in the top profile card, not the mutual list or recommendations. For a 2nd or 3rd degree profile the FIRST action is to open More (…) in that same header beside Follow or Message. Look there for Connect (accessible name Invite [full name] to connect). Ignore Message [name], Send profile in a message, Follow and Sales Navigator. If More is absent or has no Connect, look for a dedicated Connect button in that same profile header. If Pending, Withdraw, or no Connect is shown, stop for this person. Select Connect → Add a note, verify the invite dialog names the intended recipient. Report entry more-connect if found in More or header-connect if the direct button was needed after checking More. Never open Message for them. If a personalized invitation is unavailable, skip. Never send without a note. If the visible LinkedIn character limit is lower than the approved text length, stop. Never shorten or truncate the note. For verified 1st degree ONLY open the regular Message conversation and report entry first-degree-chat. Never switch from the approved channel.
Before entering text call outreach_checkpoint action claim with revision, profile, account, relationship (first/second/third) and surface (invitation-note or direct-chat) from the visible composer. Claim returns text for entry ONLY. Paste the exact returned string in one plain-text operation into the empty composer. Preserve every space, trailing space, punctuation mark, paragraph break and blank line. Never retype, trim, reflow or normalize. Read back the entire rendered textarea .value (or contenteditable innerText) using read-only browser evaluation, including all content above or below the scroll viewport. Visual wrapping is not a newline. Do not rely on screenshots, visible fragments, character counts or textContent. Call outreach_checkpoint action verify with the same identifiers, entry, degree and surface and observedText copied from this full readback, never from the claim. Only sendAllowed:true authorizes one send. Immediately before clicking Send recheck recipient and full value against the verified value. On mismatch, unreadable content or user intervention stop, leave their editor open and never overwrite their edits. Never retry or send a follow-up. After visible confirmation call action sent with same identifiers, entry and original degree, surface pending-invitation for visible Pending or sent-chat for the exact outgoing chat bubble, and optional chat thread URL. Close only your own tabs. Return {}. Targets ` +
          JSON.stringify(targets),
        checkpoint: async (args) => {
          const target = targets.find(
            (t) =>
              t.revision === args.revision && t.id === args.profile && t.account === args.account,
          )
          if (!target) return { stop: true }
          const current = (await jobs(s)).find((j) => j.id === target.jobId)
          return transaction((q) => {
            const l = q.boards[target.jobId]?.leads.find((x) => x.revision === args.revision)
            if (!l || q.run?.token !== token || q.run.until < Date.now()) return { stop: true }
            if (
              args.action !== 'sent' &&
              (!active(current) ||
                current?.company !== target.company ||
                !(current.applied || current.status === 'Applied') ||
                duplicate(q, l))
            )
              return { stop: true }
            const outcome = routeOutreach(l, args)
            if (
              outcome.saved &&
              !l.invite &&
              /^https:\/\/www\.linkedin\.com\/messaging\/thread\//.test(args.thread ?? '')
            )
              l.thread = args.thread
            return outcome
          })
        },
      })
    }
  } catch (e) {
    if (e instanceof Error && ['timeout', 'response', 'interrupted'].includes(e.message)) {
      for (const affected of new Set(jobId ? [jobId] : targets.map((t) => t.jobId))) {
        await s.kysely
          .insertInto('jobApplierEvents')
          .values({
            eventKey: 'outreach-worker:' + token + ':' + affected,
            jobId: affected,
            kind: 'outreachFailure',
            occurredAt: Date.now(),
            summary:
              e.message === 'timeout'
                ? 'LinkedIn worker timed out. Check Step 4 before retrying.'
                : 'LinkedIn worker returned no usable result. Check Step 4 before retrying.',
          })
          .onConflict((c) => c.column('eventKey').doNothing())
          .execute()
      }
    }
    if (jobId)
      await transaction((q) => {
        if (q.run?.token === token)
          q.boards[jobId].error = e instanceof Error ? e.message.slice(0, 30) : 'search'
      })
  } finally {
    await transaction((q) => {
      if (q.run?.token !== token) return
      if (jobId) {
        const b = q.boards[jobId]
        delete b.search
        b.attempt = Date.now()
      }
      for (const t of targets) {
        const l = q.boards[t.jobId].leads.find((x) => x.revision === t.revision)
        if (l?.state === 'sending') l.state = 'uncertain'
        if (l?.state === 'queued') l.state = 'blocked'
      }
      delete q.run
    })
  }
  return { processed: true }
}
