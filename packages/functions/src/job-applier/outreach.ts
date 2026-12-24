import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { z } from 'zod'
import type { SingletonServices } from '../application-types.js'
import { jobApplierPaths, lockedApplication, readJson, writeJson } from './storage.js'
import { readTracker } from './tracker.js'
import { readDraft } from './letters.js'
import { codexTurn } from './codex-client.js'
import { discover } from './outreach-search.js'
import type { OutreachLead, OutreachInput } from './outreach.schemas.js'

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
      text.length > (l.connection === 'none' ? 200 : 6000)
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
    if (!prior) {
      b.leads.push({
        ...x,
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
      mutuals: x.mutuals,
      photo: prior.photo ?? x.photo ?? undefined,
    })
    if (x.reply && prior.state === 'sent') {
      prior.reply = x.reply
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
  return {
    leads: (b?.leads ?? []).map((l) => ({ ...l, duplicate: duplicate(q, l) })),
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
export async function processOutreach(s: Services) {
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
      } else if (!search && (b.search || monitorDue(b))) search = id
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
          'Browser task. Process only these LinkedIn recipients. Verify signed-in account URL, profile, name, current company, role, connection and absence of prior outreach, new messages or pending invitation. Stop on account mismatch or restrictions. Skip any changed or ambiguous recipient. Immediately before each send call outreach_checkpoint with revision, profile, account and action claim. Only a response containing text authorizes one exact send on the specified channel, never paid. Never retry. After visible confirmation call the same tool with action sent and optional thread URL. Close only your own tabs. Return {}. Targets ' +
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
              args.action === 'claim' &&
              l.state === 'queued' &&
              active(current) &&
              current?.company === target.company &&
              (current.applied || current.status === 'Applied') &&
              !duplicate(q, l)
            ) {
              l.state = 'sending'
              l.invite = l.connection === 'none'
              return { text: l.text, channel: l.invite ? 'connection note' : 'direct message' }
            }
            if (args.action === 'sent' && l.state === 'sending') {
              l.state = 'sent'
              l.sentAt = Date.now()
              if (l.invite) l.connection = 'pending'
              if (/^https:\/\/www\.linkedin\.com\/messaging\/thread\//.test(args.thread ?? ''))
                l.thread = args.thread
              return { saved: true }
            }
            return { stop: true }
          })
        },
      })
    }
  } catch (e) {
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
