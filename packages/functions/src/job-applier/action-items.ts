import type { z } from 'zod'
import type { SingletonServices } from '#pikku/function'
import { JobId } from '../functions/applications/application-cli.schemas.js'
import type { QuestionTableRow } from '../functions/forms/forms.schemas.js'
import type { SetupView } from '../functions/providers/provider.schemas.js'
import { readSetup } from '../providers/setup.js'
import type { ActionItem } from './action-items.schemas.js'
import { stoppedRequests } from './activity.js'
import { Subject } from './assessment.schemas.js'
import { assessment } from './assessment.js'
import { listSubmissionQuestionTable } from './forms.js'
import { settings } from './inbox.js'
import { letterPdfStates } from './letter-pdf.js'
import { active, queue, submitted, type Queue, type Store } from './outreach.js'
import { HELD } from './pause.js'
import { digest, jobApplierPaths } from './storage.js'
import { readTracker } from './tracker.js'
import type { TrackerRow } from './tracker.schemas.js'

type Item = z.infer<typeof ActionItem>
/** An item before its first-seen time is known. */
export type Draft = Omit<Item, 'firstSeen'>
type Runs = Pick<NonNullable<SingletonServices['workflowRunService']>, 'listRuns' | 'getRunSteps'>
type Services = Pick<
  SingletonServices,
  'kysely' | 'catalogSheets' | 'workflowService' | 'workflowRunService' | 'logger'
>

/** The saved state the list is computed from. Nothing here is copied into an item as text. */
export type Sources = {
  jobs: z.infer<typeof TrackerRow>[]
  fields: Pick<
    z.infer<typeof QuestionTableRow>,
    'jobId' | 'fieldId' | 'kind' | 'classification' | 'required' | 'answer'
  >[]
  boards: Queue['boards']
  /** Browser requests that stopped. A review is listed only while its document still waits. */
  blocked: {
    requestId: string
    jobId: string
    kind: string
    reason: string | null
    document: string | null
  }[]
  mail: { messageId: string; movesForward: string }[]
  gates: { runId: string; step: string; jobId: string | null }[]
  setup: Pick<z.infer<typeof SetupView>, 'next' | 'about' | 'assistants'> | null
  inbox: { mailbox: string; failed: boolean } | null
}

const table = 'jobApplierActionTimes'
const page = 100
const gate = '__workflow_approval:'
const readyToSubmit = /^ready to submit\s*[-–—]\s*form complete\.?$/i
const readyForNext = /ready for Next/i

/** The same kind, job, subject and revision always give the same key. The subject stays hashed. */
function item(
  kind: Item['kind'],
  jobId: string | null,
  subject: string,
  revision: string,
  rest: Partial<Draft> = {},
): Draft {
  return {
    key: kind + ':' + digest(JSON.stringify([jobId, subject, revision])).slice(0, 32),
    kind,
    jobId,
    urgency: 'medium',
    deadline: null,
    blocks: null,
    unknown: false,
    route: '/app',
    focus: null,
    tab: null,
    message: `action__${kind}`,
    ...rest,
  }
}

/** Runs waiting at an approval gate. A run that Pause holds is not waiting for an answer. */
export async function openGates(runs?: Runs): Promise<Sources['gates']> {
  const gates: Sources['gates'] = []
  if (!runs) return gates
  for (let offset = 0; ; offset += page) {
    const suspended = await runs.listRuns({
      status: 'suspended',
      limit: page,
      offset,
    })
    for (const run of suspended) {
      if (run.error?.code === HELD) continue
      const steps = await runs.getRunSteps(run.id)
      const open = steps.find(
        (step) =>
          step.stepName.startsWith(gate) &&
          (step.status === 'running' || step.status === 'suspended'),
      )
      if (!open) continue
      // Only the job's ID is read from the input. The rest may be private.
      const input: Record<string, unknown> = run.input ?? {}
      const jobId = JobId.safeParse(input.jobId ?? input.id)
      gates.push({
        runId: run.id,
        step: open.stepName,
        jobId: jobId.data ?? null,
      })
    }
    if (suspended.length < page) break
  }
  return gates
}

/** Everything that waits for the person, from saved state alone. Not yet in order. */
export function listItems(s: Sources): Draft[] {
  const out: Draft[] = []
  const jobs = new Map(s.jobs.filter((job) => !job.hiddenFromTracker).map((job) => [job.id, job]))

  for (const { runId, step, jobId } of s.gates)
    out.push(
      item('approval', jobId && jobs.has(jobId) ? jobId : null, runId, step, {
        blocks: 'job',
        route: '/app/workflows',
        focus: 'run:' + runId,
      }),
    )

  for (const run of s.blocked) {
    const job = jobs.get(run.jobId)
    if (!job || run.reason === 'cancelled') continue
    if (run.kind === 'review') {
      out.push(
        item('reviewBlocked', job.id, run.requestId, run.reason ?? '', {
          route: run.document === 'letter' ? '/app/letters' : '/app/resume',
        }),
      )
      continue
    }
    const request = job.requests.find((r) => r.token === run.requestId)
    if (!request) continue
    // A fill that stopped half-way may have typed into the employer's form.
    const interrupted = request.kind === 'fill' && run.reason === 'interrupted'
    out.push(
      item(interrupted ? 'fillInterrupted' : 'browserBlocked', job.id, run.requestId, '', {
        urgency: 'high',
        blocks: 'job',
        unknown: interrupted,
        route: request.kind === 'lead' ? '/app/outreach' : '/app/forms',
        focus: 'request:' + run.requestId,
      }),
    )
  }

  for (const job of jobs.values()) {
    if (!active(job)) continue
    if (job.downloadState === 'blocked')
      out.push(
        item('downloadBlocked', job.id, '', '', {
          urgency: 'low',
          blocks: 'job',
        }),
      )
    if (job.letterPdf === 'failed')
      out.push(
        item('letterPdf', job.id, '', '', {
          blocks: 'job',
          route: '/app/letters',
        }),
      )
    if (submitted(job) || job.requests.length) continue
    const form = { blocks: 'job', route: '/app/forms' } as const
    const last = job.lastAction.trim()
    if (readyToSubmit.test(last)) {
      out.push(item('submit', job.id, '', '', { ...form, urgency: 'high' }))
      continue
    }
    if (readyForNext.test(last)) {
      out.push(item('nextPage', job.id, '', '', form))
      continue
    }
    // Files come from the documents, and private questions are answered in the employer's form.
    const missing = s.fields.filter(
      (f) =>
        f.jobId === job.id &&
        f.required &&
        f.kind !== 'file' &&
        f.classification !== 'sensitive' &&
        f.classification !== 'blocked' &&
        f.answer?.state !== 'approved',
    )
    if (missing.length)
      out.push(
        item('answers', job.id, '', '', {
          ...form,
          focus: 'field:' + missing[0].fieldId,
          count: missing.length,
        }),
      )
  }

  for (const [jobId, board] of Object.entries(s.boards)) {
    const job = jobs.get(jobId)
    if (!job) continue
    for (const lead of board.leads) {
      const to = { route: '/app/outreach', focus: 'lead:' + lead.id } as const
      if (lead.state === 'uncertain')
        out.push(
          item('sendUncertain', jobId, lead.id, lead.revision, {
            ...to,
            urgency: 'high',
            unknown: true,
          }),
        )
      else if (lead.state === 'replied')
        out.push(
          item('outreachReply', jobId, lead.id, lead.reply ?? '', {
            ...to,
            urgency: 'high',
          }),
        )
      else if (!active(job)) continue
      else if (lead.state === 'blocked')
        out.push(
          item('outreachBlocked', jobId, lead.id, '', {
            ...to,
            urgency: 'low',
          }),
        )
      else if (lead.state === 'draft' && submitted(job) && lead.text.trim())
        out.push(item('outreachDraft', jobId, lead.id, '', to))
    }
  }

  for (const { messageId, movesForward } of s.mail)
    out.push(
      item('mail', null, messageId, '', {
        urgency: movesForward === 'yes' ? 'high' : 'medium',
        tab: 'emails',
        focus: 'mail:' + messageId,
      }),
    )
  if (s.inbox?.failed) out.push(item('mailCheck', null, s.inbox.mailbox, '', { focus: 'inbox' }))

  if (s.setup) {
    const { next, about } = s.setup
    const assistant = s.setup.assistants.find(({ id }) => id === about)
    const all = { urgency: 'high', blocks: 'all', focus: 'assistant' } as const
    const kind = (
      {
        install: 'assistantInstall',
        choose: 'assistantChoose',
        check: 'assistantCheck',
        fix: 'assistantFix',
        thread: 'assistantThread',
      } as const
    )[next as string]
    // A usage limit with a known end is work that waits, not a thing to do.
    const waits = next === 'fix' && assistant?.problem === 'quota' && assistant.resumeAt !== null
    if (kind && !waits)
      out.push(item(kind, null, about ?? '', (next === 'fix' && assistant?.problem) || '', all))
    if (assistant?.missing.browser) out.push(item('browserTools', null, assistant.id, '', all))
    if (assistant?.missing.mail && s.inbox)
      out.push(item('mailTools', null, assistant.id, '', { focus: 'assistant' }))
  }
  return [...new Map(out.map((each) => [each.key, each])).values()]
}

const rank = (i: Item) =>
  i.unknown ? 0 : i.deadline !== null ? 1 : i.blocks === 'job' ? 2 : i.blocks === 'all' ? 3 : 4

/**
 * Unknown outcomes, then deadlines soonest first, then what blocks a job, then what blocks all
 * work, then the rest. Oldest first within each.
 */
export const inOrder = (items: Item[]) =>
  [...items].sort(
    (a, b) =>
      rank(a) - rank(b) ||
      (a.deadline ?? 0) - (b.deadline ?? 0) ||
      a.firstSeen - b.firstSeen ||
      (a.key < b.key ? -1 : 1),
  )

/**
 * Records when each item was first seen and when it left the list, then returns the list in
 * order. One row for each time an item is open, so reading again changes nothing.
 */
export async function stamp(db: Store, open: Draft[], now = Date.now()): Promise<Item[]> {
  const keys = open.map(({ key }) => key)
  if (open.length)
    await db
      .insertInto(table)
      .values(
        open.map(({ key, kind, jobId }) => ({
          itemKey: key,
          kind,
          jobId,
          firstSeenMs: now,
        })),
      )
      .onConflict((c) => c.column('itemKey').where('actedMs', 'is', null).doNothing())
      .execute()
  await db
    .updateTable(table)
    .set({ actedMs: now })
    .where('actedMs', 'is', null)
    .$if(keys.length > 0, (query) => query.where('itemKey', 'not in', keys))
    .execute()
  const rows = await db
    .selectFrom(table)
    .select(['itemKey', 'firstSeenMs'])
    .where('actedMs', 'is', null)
    .execute()
  const seen = new Map(rows.map((row) => [row.itemKey, row.firstSeenMs]))
  return inOrder(open.map((each) => ({ ...each, firstSeen: seen.get(each.key) ?? now })))
}

async function sources(services: Services): Promise<Sources> {
  const { kysely: db, catalogSheets, workflowRunService: runs, logger } = services
  const paths = jobApplierPaths()
  const tracker = await readTracker(db, catalogSheets, paths)
  const jobs = await letterPdfStates(tracker.jobs, runs, logger)
  const { mailbox } = settings()
  const stopped = await stoppedRequests(db)
  const inbox = mailbox
    ? await db
        .selectFrom('jobApplierInbox')
        .select('lastError')
        .where('mailbox', '=', mailbox)
        .executeTakeFirst()
    : undefined
  return {
    jobs,
    fields: await listSubmissionQuestionTable(
      catalogSheets,
      undefined,
      paths,
      Object.fromEntries(jobs.map(({ id, title, company }) => [id, { title, company }])),
    ),
    boards: (await queue(db)).boards,
    blocked: stopped.filter(({ kind, jobId, document, requestId }) => {
      if (kind !== 'review') return true
      const key = Subject.safeParse({ jobId, document })
      const saved = key.success ? assessment(key.data, paths) : null
      return !!saved?.pending && saved.revision === requestId
    }),
    mail: mailbox
      ? await db
          .selectFrom('jobApplierMail')
          .select(['messageId', 'movesForward'])
          .where('mailbox', '=', mailbox)
          .where('state', '=', 'review')
          .orderBy('sentAt')
          .execute()
      : [],
    gates: await openGates(runs),
    setup: await readSetup(services),
    inbox: mailbox ? { mailbox, failed: !!inbox?.lastError } : null,
  }
}

/** The Needs-you list. It is computed on every read; only its times are stored. */
export async function actionItems(services: Services, now = Date.now()) {
  return {
    items: await stamp(services.kysely, listItems(await sources(services)), now),
  }
}
