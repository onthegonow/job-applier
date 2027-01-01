import type { z } from 'zod'
import type { SingletonServices } from '#pikku/function'
import type { QuestionTableRow } from '../schemas/forms/forms.schemas.js'
import { cutOffSearch, newestRun, readRun } from '../job-search/job-search-run.js'
import * as clinics from '../health-outreach/find-clinics-run.js'
import type { JobSearchRun } from '../job-search/job-search-run.schemas.js'
import { appName } from '../providers/adapters/plugin-files.js'
import { fixWords } from '../providers/fix-words.js'
import type { SetupView } from '../schemas/providers/provider.schemas.js'
import { stepTitle } from '../lib/step-name.js'
import { repliesForPerson } from '../interviews/interview-reply.js'
import { interviewReplyApproval } from '../interviews/interview-reply.schemas.js'
import { jobsWithReading } from '../interviews/prep.js'
import { browserChoice } from '../services/background-browser.js'
import { readSetup } from '../providers/setup.js'
import { calls, interrupts } from './action-calls.js'
import { sentence } from './action-words.js'
import { justCutOff, nextStep, readProgress } from './next-step.js'
import type { ActionItem, ActionList, FeedPart, WorkItem } from './action-items.schemas.js'
import { requestStatus, stoppedRequests, trackerActivity } from './activity.js'
import { savedAnswers } from './document-evidence.js'
import { withheldReasons } from './fill-fields.js'
import { checkedGates, type CheckedGate } from './application-review.js'
import { Subject } from './assessment.schemas.js'
import { assessment } from './assessment.js'
import { listSubmissionQuestionTable } from './forms.js'
import { feed } from './inbox.js'
import { readChecks } from '../refresh/checks.js'
import { settings } from '../refresh/settings.js'
import { letterPdfStates } from './letter-pdf.js'
import { documentProposals, fits } from './document-proposals.js'
import { editorSnapshot } from './drafts.js'
import { menuState } from './notify.js'
import { active, queue, submitted, type Queue, type Store } from './outreach.js'
import { pauseState } from './pause.js'
import { studiesForPerson } from './peer-study.js'
import { rulesForPerson } from '../learning/rules.js'
import { digest, jobApplierPaths } from './storage.js'
import { approvalGate, openGates } from './open-gates.js'
import { mainResumeReading } from './resume-reading.js'
import { resumeApproval } from './resume-reading.schemas.js'
import { readTracker } from './tracker.js'
import type { TrackerActivity, TrackerRow } from './tracker.schemas.js'

/** An item before the words for the main agent are added. */
type Item = Omit<
  z.infer<typeof ActionItem>,
  'text' | 'title' | 'company' | 'contact' | 'notify' | 'ask' | 'how'
>
/** An item before its first-seen time is known. */
export type Draft = Omit<Item, 'firstSeen'>
export type Work = z.infer<typeof WorkItem>
type Runs = Pick<
  NonNullable<SingletonServices['workflowRunService']>,
  'listRuns' | 'getRun' | 'getRunSteps'
>
type Services = Pick<
  SingletonServices,
  'kysely' | 'catalogSheets' | 'workflowService' | 'workflowRunService' | 'logger'
>

/** The saved state the list is computed from. Nothing here is copied into an item as text. */
export type Sources = {
  jobs: z.infer<typeof TrackerRow>[]
  fields: Pick<
    z.infer<typeof QuestionTableRow>,
    'jobId' | 'formId' | 'fieldId' | 'kind' | 'classification' | 'required' | 'answer'
  >[]
  boards: Queue['boards']
  /** Browser requests that stopped. A review is listed only while its document still waits. */
  blocked: {
    requestId: string
    jobId: string
    kind: string
    reason: string | null
    document: string | null
    /** Only for one that goes on by itself once the person did this in their own browser. */
    state?: string
    waitsFor?: string | null
  }[]
  mail: { messageId: string; movesForward: string; kind: string }[]
  /** Emails with an offer that are filed to a job. */
  offers: { messageId: string; jobId: string }[]
  /** Written documents the person has not decided on. A new draft has a new revision. */
  drafts: {
    jobId: string
    document: 'resume' | 'letter'
    revision: string
    /** `asks`: only its questions are left. `failed`: nothing usable was written. */
    state?: 'asks' | 'failed'
    questions?: number
  }[]
  gates: CheckedGate[]
  /** Prepared interview replies: one that waits for a yes or no, or a send nobody could confirm. */
  replies: {
    id: string
    jobId: string
    runId: string | null
    state: 'review' | 'uncertain' | 'failed'
  }[]
  /** The main résumé's reading, while it waits for the person or could not be done. */
  resume: { runId: string; revision: number; unread?: boolean } | null
  /** The opportunities that have an earlier round's questions and requirements saved. */
  readings: string[]
  /** Studies of LinkedIn profiles that wait for a first vote, or whose run stopped for the person. */
  studies: Awaited<ReturnType<typeof studiesForPerson>>
  /** The rules the app suggested that the person has not answered, the newest first. */
  rules: string[]
  setup: Pick<z.infer<typeof SetupView>, 'next' | 'about' | 'assistants'> | null
  inbox: { mailbox: string; failed: boolean } | null
  /** What stops Job Applier's own browser, while it is in use. */
  browserProblem?: 'browserSignIn' | 'browserCheck' | 'browserStart' | 'browserNone' | null
  /** The newest search for jobs, while it needs the person or has just found something. */
  search?: (Pick<JobSearchRun, 'runId' | 'stop' | 'summary'> & { added?: number }) | null
  /** The newest search for clinics, in the same way. */
  clinics?: { runId: string; summary: string; added?: number } | null
  /** Where each application that is under way stands. Left out while that could not be read. */
  progress?: {
    /** Jobs that something works on now. */
    busy: Set<string>
    /** Jobs whose résumé was written, and those that lack a letter they need. */
    written: Set<string>
    unwritten: Set<string>
    /** The newest run that could not prepare an application, by job. */
    unprepared: Map<string, string>
    now: number
  }
  /** What a person who finished setup has not done yet. */
  firstSteps?: Awaited<ReturnType<typeof firstSteps>>
}

/** The one thing to say about the background browser. */
function browserProblem(browser: Awaited<ReturnType<typeof browserChoice>>) {
  if (browser.use !== 'background') return null
  const signedOut = browser.linkedin === 'signed_out'
  if (browser.personProblem && (signedOut || browser.startFailedAt)) return 'browserNone'
  if (signedOut) return 'browserSignIn'
  if (browser.linkedin === 'check') return 'browserCheck'
  return browser.startFailedAt ? 'browserStart' : null
}

/** What the Working section is computed from. A request whose status is null could not be read. */
export type Workload = Pick<Sources, 'jobs' | 'setup'> & {
  requests: Map<string, Work['request']>
  activity: z.infer<typeof TrackerActivity>[]
  /** The mail check's run, from Pikku. */
  mailCheck: Pick<Work, 'state' | 'step'> | null
  /** The search for jobs that is running. */
  search?: JobSearchRun | null
}

const table = 'jobApplierActionTimes'
const day = 24 * 3600_000
/** The tray's own place in the news. It moves when the person dismisses updates. */
const tray = 'activity-tray'
const readyToSubmit = /^ready to submit\s*[-–—]\s*form complete(?:\.|$)/i
const checkLeft = /human check is left/i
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
    runId: null,
    ...rest,
  }
}

/** Everything that waits for the person, from saved state alone. Not yet in order. */
export function listItems(s: Sources): Draft[] {
  const out: Draft[] = []
  const jobs = new Map(s.jobs.filter((job) => !job.hiddenFromTracker).map((job) => [job.id, job]))

  // A reply's gate has its own item, on the page that shows the draft.
  const replyGate = approvalGate + interviewReplyApproval
  // So has the main résumé's. One that was replaced on its way to the gate waits for nobody.
  const resumeGate = approvalGate + resumeApproval
  if (s.resume?.unread)
    out.push(
      item('resumeUnread', null, 'main', String(s.resume.revision), {
        ...{ urgency: 'high', runId: s.resume.runId },
        ...{ route: '/app/settings', focus: 'resume' },
      }),
    )
  for (const { runId, step, jobId, blocked } of s.gates) {
    if (step === resumeGate && runId === s.resume?.runId)
      out.push(
        item('resumeReview', null, 'main', String(s.resume.revision), {
          urgency: 'high',
          route: '/app/resume',
          runId,
        }),
      )
    if (step === replyGate || step === resumeGate) continue
    if (blocked) {
      const job = jobId && jobs.get(jobId)
      // A document that is written or waits comes first, and is listed itself.
      if (blocked.open || !job || !active(job) || submitted(job)) continue
      out.push(
        item('approvalOutdated', jobId, runId, step, {
          blocks: 'job',
          route: '/app/resume',
          reason: blocked.next,
        }),
      )
      continue
    }
    // The person says yes or no to the main chat, which records it. The job's own steps show
    // what there is to review, and the run is named for the chat.
    const known = jobId && jobs.has(jobId) ? jobId : null
    out.push(
      item('approval', known, runId, step, {
        blocks: 'job',
        route: known ? '/app/resume' : '/app',
        focus: 'run:' + runId,
        runId,
      }),
    )
  }

  for (const reply of s.replies) {
    const to = {
      urgency: 'high',
      route: '/app/interviews',
      focus: 'reply:' + reply.id,
      runId: reply.runId,
    } as const
    const jobId = jobs.has(reply.jobId) ? reply.jobId : null
    // Until the status moves on, the company still waits for an answer.
    if (reply.state === 'failed') {
      if (jobId && jobs.get(jobId)?.status === 'Interview Requested')
        out.push(item('interviewReplyFailed', jobId, reply.id, '', { ...to, blocks: 'job' }))
      continue
    }
    if (reply.state === 'uncertain')
      out.push(item('interviewReplyUncertain', jobId, reply.id, '', { ...to, unknown: true }))
    // Only while Pikku's run waits at the gate: a run that Pause holds is not waiting for an answer.
    else if (s.gates.some((g) => g.runId === reply.runId && g.step === replyGate))
      out.push(item('interviewReply', jobId, reply.id, '', { ...to, blocks: 'job' }))
  }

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
    const waits = run.state === 'running' && run.waitsFor
    const withheld = withheldReasons.find((reason) => reason === run.reason)
    out.push(
      item(
        waits
          ? waits === 'browser'
            ? 'openBrowser'
            : 'checkInBrowser'
          : interrupted
            ? 'fillInterrupted'
            : (withheld ?? 'browserBlocked'),
        job.id,
        run.requestId,
        '',
        {
          urgency: 'high',
          blocks: 'job',
          unknown: interrupted,
          route: request.kind === 'lead' ? '/app/outreach' : '/app/forms',
          focus: 'request:' + run.requestId,
        },
      ),
    )
  }

  for (const job of jobs.values()) {
    if (!active(job)) continue
    // A star that came while no assistant could read the posting was never taken up.
    const unread = job.selected && !job.downloaded && !job.downloadState && !submitted(job)
    if (job.downloadState === 'blocked' || (s.progress && unread))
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
    // It stays until the status moves on: nothing saved says the person has read the sheet.
    if (job.status === 'Interview Scheduled' && s.readings.includes(job.id))
      out.push(
        item('interviewPrep', job.id, '', '', {
          route: '/app/interviews',
          focus: 'prep:' + job.id,
        }),
      )
    if (!submitted(job))
      for (const draft of s.drafts.filter((d) => d.jobId === job.id)) {
        const { document, revision, state, questions } = draft
        if (job.completed.includes(document)) continue
        const letter = document === 'letter'
        const kind =
          state === 'asks'
            ? 'resumeQuestions'
            : state === 'failed'
              ? (`${document}Failed` as const)
              : (`${document}Draft` as const)
        out.push(
          item(kind, job.id, '', revision, {
            ...{ blocks: 'job', runId: revision, count: questions },
            route: letter ? '/app/letters' : '/app/resume',
          }),
        )
      }
    if (submitted(job) || job.requests.length) continue
    const form = { blocks: 'job', route: '/app/forms' } as const
    const last = job.lastAction.trim()
    if (checkLeft.test(last)) {
      out.push(item('humanCheck', job.id, '', '', { ...form, urgency: 'high' }))
      continue
    }
    if (readyToSubmit.test(last)) {
      out.push(item('submit', job.id, '', '', { ...form, urgency: 'high' }))
      continue
    }
    // Each page that is filled in waits anew. The first keeps the key it always had.
    const filled = job.verifiedPages?.length ?? 0
    if (readyForNext.test(last)) {
      out.push(item('nextPage', job.id, '', filled > 1 ? String(filled) : '', form))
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
    const forms = new Set(s.fields.filter((f) => f.jobId === job.id).map((f) => f.formId)).size
    if (missing.length && !s.progress?.busy.has(job.id))
      out.push(
        item('answers', job.id, '', forms > 1 ? String(forms) : '', {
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

  for (const { messageId, movesForward, kind } of s.mail) {
    const offer = kind === 'offer'
    out.push(
      item(offer ? 'offer' : 'mail', null, messageId, '', {
        urgency: offer || movesForward === 'yes' ? 'high' : 'medium',
        tab: 'emails',
        focus: 'mail:' + messageId,
      }),
    )
  }
  // It stays until the person moves the status on. Its key names only the email, so filing one
  // that was already listed above is no news, and later emails about the same offer add nothing.
  const offered = new Set<string>()
  for (const { messageId, jobId } of s.offers) {
    if (jobs.get(jobId)?.status !== 'Offer' || offered.has(jobId)) continue
    offered.add(jobId)
    out.push({ ...item('offer', null, messageId, '', { urgency: 'high' }), jobId })
  }
  // Its retry is the tray's own Check email button, so it names no place to land.
  if (s.inbox?.failed) out.push(item('mailCheck', null, s.inbox.mailbox, ''))

  // A study that ran again and stopped again is a new item.
  for (const { id, state, runId } of s.studies)
    out.push(
      item(state === 'ready' ? 'peersReady' : 'peersBlocked', null, id, runId ?? '', {
        route: '/app/peers',
        focus: 'study:' + id,
        runId,
      }),
    )

  // One item for all of them, however many come or go.
  if (s.rules.length)
    out.push(
      item('rulesReady', null, 'rules', '', {
        urgency: 'low',
        route: '/app/rules',
        focus: 'rule:' + s.rules[0],
        count: s.rules.length,
      }),
    )

  if (s.browserProblem)
    out.push(
      item(s.browserProblem, null, 'linkedin', '', {
        urgency: 'high',
        route: '/app/settings',
        focus: 'browser',
      }),
    )

  // What stops the browser has the item above.
  if (
    s.search &&
    !s.search.added &&
    !(s.search.stop && s.search.stop !== 'limit' && s.browserProblem)
  )
    out.push(
      item('jobSearch', null, 'search', s.search.runId, {
        route: '/app/settings',
        focus: s.search.stop ? 'browser' : 'search',
        ...{ reason: s.search.summary, runId: s.search.runId },
      }),
    )

  // What a search found is offered for a day.
  if (s.search?.added)
    out.push(
      item('jobsFound', null, 'search', s.search.runId, {
        ...{ count: s.search.added, runId: s.search.runId },
      }),
    )
  if (s.clinics)
    out.push(
      item(s.clinics.added ? 'clinicsFound' : 'clinicSearch', null, 'clinics', s.clinics.runId, {
        ...{ count: s.clinics.added, runId: s.clinics.runId, reason: s.clinics.summary },
        tab: 'health',
      }),
    )

  if (s.firstSteps?.search)
    out.push(
      item('firstSearch', null, 'setup', '', {
        reason:
          'Setup is done and no job is in the tracker yet. Offer to run the first job search now, with startJobSearch.',
      }),
    )
  if (s.firstSteps?.mail)
    out.push(
      item('connectMail', null, 'setup', '', {
        urgency: 'low',
        route: '/app/settings',
        focus: 'email',
        reason: `No mail is connected. If the person wants replies to their applications tracked, they enter the mail address in Settings in the ${s.firstSteps.app} window. It is optional.`,
      }),
    )

  if (s.setup) {
    const { next, about } = s.setup
    const assistant = s.setup.assistants.find(({ id }) => id === about)
    const to = { route: '/app/settings', focus: 'assistant' } as const
    const all = { urgency: 'high', blocks: 'all', ...to } as const
    const kind = (
      {
        install: 'assistantInstall',
        choose: 'assistantChoose',
        check: 'assistantCheck',
        fix: 'assistantFix',
        thread: 'assistantThread',
      } as const
    )[next as string]
    // A usage limit is work that waits, not a thing to do: the run asks again by itself, with
    // or without a known end.
    const waits = next === 'fix' && assistant?.problem === 'quota'
    if (kind && !waits)
      out.push(
        item(kind, null, about ?? '', (next === 'fix' && assistant?.problem) || '', {
          ...all,
          reason: (next === 'fix' && assistant && fixWords(assistant)) || undefined,
        }),
      )
    if (assistant?.missing.browser) out.push(item('browserTools', null, assistant.id, '', all))
    if (assistant?.missing.mail && s.inbox) out.push(item('mailTools', null, assistant.id, '', to))
  }

  // Last, because a job that waits for the person in any other way is not offered its next step.
  // With no assistant to do it, that comes first.
  if (s.progress && !out.some(({ blocks }) => blocks === 'all')) {
    const waiting = new Set(out.map(({ jobId }) => jobId))
    for (const job of jobs.values()) {
      const next = !waiting.has(job.id) && nextStep(job, s, s.progress)
      if (next) out.push(item(next.kind, job.id, '', next.revision, stepPlaces[next.kind]))
    }
  }
  return [...new Map(out.map((each) => [each.key, each])).values()]
}

const stepPlaces = {
  resumeNext: { blocks: 'job', route: '/app/resume' },
  formNext: { blocks: 'job', route: '/app/forms' },
  letterNext: { blocks: 'job', route: '/app/letters' },
  prepareNext: { blocks: 'job', route: '/app/resume' },
  prepareFailed: { blocks: 'job', route: '/app/resume' },
  fillNext: { blocks: 'job', route: '/app/forms' },
  outreachNext: { blocks: 'job', route: '/app/outreach' },
  applicationDone: { urgency: 'low', route: '/app/outreach' },
} as const

const rank = (i: Item) => (i.unknown ? 0 : i.deadline !== null ? 1 : 2)
const urgency = (i: Item) => ['high', 'medium', 'low'].indexOf(i.urgency)
const blocking = (i: Item) => (i.blocks === 'job' ? 0 : i.blocks === 'all' ? 1 : 2)

/**
 * Unknown outcomes, then deadlines soonest first, then by urgency. Within one urgency, what blocks
 * a job, then what blocks all work, then the rest. Oldest first within each.
 */
export const inOrder = (items: Item[]) =>
  [...items].sort(
    (a, b) =>
      rank(a) - rank(b) ||
      (a.deadline ?? 0) - (b.deadline ?? 0) ||
      urgency(a) - urgency(b) ||
      blocking(a) - blocking(b) ||
      a.firstSeen - b.firstSeen ||
      (a.key < b.key ? -1 : 1),
  )

/**
 * Records when each item was first seen and when it left the list, then returns the list in
 * order. One row for each time an item is open, so reading again changes nothing.
 */
export async function stamp(db: Store, open: Draft[], now = Date.now()): Promise<Item[]> {
  const keys = open.map(({ key }) => key)
  // `now` is when this reader began. Two readers at one moment can hold different lists, so each
  // changes only what is older than itself: it never closes a row that opened after it began,
  // and never opens again an item that closed after it began. All in one transaction.
  const rows = await db.transaction().execute(async (tx) => {
    const closedSince = keys.length
      ? await tx
          .selectFrom(table)
          .select('itemKey')
          .where('itemKey', 'in', keys)
          .where('actedMs', '>', now)
          .execute()
      : []
    const late = new Set(closedSince.map((row) => row.itemKey))
    const fresh = open.filter(({ key }) => !late.has(key))
    if (fresh.length)
      await tx
        .insertInto(table)
        .values(
          fresh.map(({ key, kind, jobId }) => ({
            itemKey: key,
            kind,
            jobId,
            firstSeenMs: now,
          })),
        )
        .onConflict((c) => c.column('itemKey').where('actedMs', 'is', null).doNothing())
        .execute()
    await tx
      .updateTable(table)
      .set({ actedMs: now })
      .where('actedMs', 'is', null)
      .where('firstSeenMs', '<=', now)
      .$if(keys.length > 0, (query) => query.where('itemKey', 'not in', keys))
      .execute()
    return tx
      .selectFrom(table)
      .select(['itemKey', 'firstSeenMs'])
      .where('actedMs', 'is', null)
      .execute()
  })
  const seen = new Map(rows.map((row) => [row.itemKey, row.firstSeenMs]))
  return inOrder(open.map((each) => ({ ...each, firstSeen: seen.get(each.key) ?? now })))
}

/** Queued, running and waiting work, from saved state and Pikku's runs. Blocked work is kept. */
export function workItems(w: Workload): Work[] {
  const out: Work[] = []
  const work = (
    kind: Work['kind'],
    jobId: string | null,
    subject: string,
    state: Work['state'],
    rest: Partial<Work> = {},
  ): Work => ({
    key: [kind, jobId ?? '', subject].join(':'),
    kind,
    jobId,
    state,
    route: '/app',
    document: null,
    step: null,
    progress: null,
    until: null,
    threadId: null,
    requestId: null,
    request: null,
    ...rest,
  })
  const jobs = w.jobs.filter((job) => !job.hiddenFromTracker)
  for (const job of jobs) {
    for (const { token, kind } of job.requests) {
      const request = w.requests.get(token) ?? null
      // A finished request leaves the job on the tracker's next save.
      if (request?.state === 'done' || request?.state === 'cancelled') continue
      const fields = request?.progress?.fields ?? []
      const started = request?.state === 'running' || request?.state === 'blocked'
      out.push(
        work(kind, job.id, token, request?.waitsFor ? 'waiting' : (request?.state ?? 'unknown'), {
          route: kind === 'lead' ? '/app/outreach' : '/app/forms',
          progress:
            started && fields.length
              ? {
                  done: fields.filter((f) => f.state === 'filled' || f.state === 'existing').length,
                  total: fields.length,
                }
              : null,
          threadId: request?.threadId ?? null,
          requestId: token,
          request,
        }),
      )
    }
    if (job.letterPdf === 'pending')
      out.push(work('pdf', job.id, '', 'running', { route: '/app/letters' }))
  }
  for (const each of w.activity) {
    if (!jobs.some((job) => job.id === each.jobId)) continue
    out.push(
      work(each.kind, each.jobId, each.document ?? '', each.state, {
        route:
          each.kind === 'outreach'
            ? '/app/outreach'
            : each.document === 'letter'
              ? '/app/letters'
              : '/app/resume',
        document: each.document ?? null,
        // An outreach step names people. Only a generation's is passed on.
        step: each.kind === 'generation' ? (each.step ?? null) : null,
        threadId: each.threadId ?? null,
        requestId: each.requestId ?? null,
      }),
    )
  }
  if (w.mailCheck) out.push(work('mailCheck', null, '', w.mailCheck.state, w.mailCheck))
  if (w.search)
    out.push(
      work('jobSearch', null, '', w.search.waiting ? 'waiting' : 'running', {
        step: w.search.current,
        progress: {
          done: w.search.places.filter(({ state }) => !['waiting', 'searching'].includes(state))
            .length,
          total: w.search.places.length,
        },
      }),
    )
  // A usage limit with a known end is a wait. Without one it is a Needs-you item.
  for (const { id, problem, resumeAt } of w.setup?.assistants ?? [])
    if (id === w.setup?.about && problem === 'quota')
      out.push(work('usageLimit', null, id, 'waiting', { until: resumeAt }))
  return out
}

/** The mail check's run and the step it is on. Pikku's run is the only record of its progress. */
async function mailCheckRun(runs: Runs): Promise<Workload['mailCheck']> {
  for (const state of ['running', 'suspended'] as const) {
    const [run] = await runs.listRuns({
      workflowName: 'reviewApplicationInbox',
      status: state,
      limit: 1,
    })
    if (!run) continue
    const steps = await runs.getRunSteps(run.id)
    const step = steps.find((s) => s.status === 'running') ?? steps.at(-1)
    return {
      state: state === 'running' ? 'running' : 'waiting',
      step: step ? stepTitle(step.stepName) : null,
    }
  }
  return null
}

/** The résumé suggestions and letters that were written and that the person has not settled. */
export async function writtenDrafts(
  { kysely, logger, workflowService }: Pick<Services, 'kysely' | 'logger'> & Partial<Services>,
  jobs: (Pick<Sources['jobs'][number], 'id' | 'downloaded'> &
    Partial<Pick<Sources['jobs'][number], 'completed'>>)[],
  paths = jobApplierPaths(),
  now = Date.now(),
): Promise<Sources['drafts']> {
  const undecided = await kysely
    .selectFrom('jobApplierLearningSuggestions as s')
    .innerJoin('jobApplierLearningRuns as r', 'r.runId', 's.runId')
    .select(['r.jobId', 'r.runId', 'r.resume'])
    .select(['s.field', 's.proposedText', 's.originalText', 's.placeholder'])
    // Rebuilt from old runs, so nobody waits for an answer to them.
    .where('r.recovered', '=', 0)
    // A suggestion whose last word is an undo is open again. An edit of the text is no decision.
    .where((e) =>
      e.not(
        e.exists(
          e
            .selectFrom('jobApplierLearningEvents as v')
            .select('v.eventId')
            .whereRef('v.suggestionId', '=', 's.suggestionId')
            .where('v.kind', 'in', ['accept', 'reject', 'unknown', 'superseded'])
            .where((w) =>
              w.not(
                w.exists(
                  w
                    .selectFrom('jobApplierLearningEvents as later')
                    .select('later.eventId')
                    .whereRef('later.suggestionId', '=', 'v.suggestionId')
                    .whereRef('later.eventId', '>', 'v.eventId')
                    .where('later.kind', '=', 'undo'),
                ),
              ),
            ),
        ),
      ),
    )
    .execute()
  // The editor offers nothing for a line that was rewritten since, so that waits for nobody.
  const texts = new Map<string, Record<string, string> | null>()
  const textOf = ({ jobId, runId, resume }: (typeof undecided)[number]) => {
    if (!texts.has(runId))
      try {
        const side = resume === 'us' ? 'us' : 'eu'
        texts.set(runId, editorSnapshot(side, paths.root, jobId).fields)
      } catch (error) {
        logger.warn('A résumé could not be read for the Needs-you list.', error as Error)
        texts.set(runId, null)
      }
    return texts.get(runId)
  }
  const open = undecided.filter((row) => {
    const fields = textOf(row)
    const change = {
      ...{ field: row.field, text: row.proposedText },
      ...{ original: row.originalText ?? undefined, placeholder: row.placeholder ?? undefined },
    }
    return !fields || fits(fields, change)
  })
  const drafts: Sources['drafts'] = [
    ...new Map(open.map(({ jobId, runId }) => [runId, jobId])),
  ].map(([runId, jobId]) => ({ jobId, document: 'resume', revision: runId }))
  for (const { id, downloaded, completed = [] } of jobs) {
    if (!downloaded) continue
    for (const document of ['resume', 'letter'] as const) {
      if (completed.includes(document)) continue
      try {
        const all = await documentProposals({ kysely, workflowService }, id, document, paths)
        const given =
          document === 'resume' && all.length && (await savedAnswers(kysely, id)).answers
        for (const each of all) {
          const at = { jobId: id, document, revision: each.runId }
          if (each.state === 'failed' && justCutOff(await workflowService?.getRun(each.runId), now))
            continue
          if (each.state === 'failed' || each.state === 'rejected')
            drafts.push({ ...at, state: 'failed' })
          // A saved letter is theirs. Only the changes that a newer one suggests to it wait.
          else if (document === 'letter') {
            if (each.state === 'waiting') drafts.push(at)
          } else if ('proposal' in each) {
            const questions = (each.proposal.questions ?? []).filter(
              (asked) =>
                !(given || []).some((a) => a.runId === each.runId && a.question === asked.id),
            ).length
            const draft = drafts.find(({ revision }) => revision === each.runId)
            if (!questions) continue
            if (draft) draft.questions = questions
            // Once its changes are decided, the person has seen the questions beside them.
            else if (!each.proposal.changes.length) drafts.push({ ...at, state: 'asks', questions })
          }
        }
      } catch (error) {
        logger.warn(`A ${document} could not be read for the Needs-you list.`, error as Error)
      }
    }
  }
  return drafts
}

/** Connecting mail is optional, so it is offered only for a while after setup. */
const offerMail = 7 * day

/** What a person who finished setup has not done yet, or null before that. */
export async function firstSteps(db: Services['kysely'], jobs: number, now = Date.now()) {
  const finished = await db
    .selectFrom('jobApplierOnboarding')
    .select('completedMs')
    .executeTakeFirst()
  if (!finished) return null
  return {
    app: appName(jobApplierPaths().root),
    search: !jobs,
    mail: !settings().mailbox && now - finished.completedMs < offerMail,
  }
}

async function sources(services: Services, now: number): Promise<Sources> {
  const { kysely: db, catalogSheets, workflowRunService: runs, logger } = services
  const paths = jobApplierPaths()
  const tracker = await readTracker(db, catalogSheets, paths)
  const jobs = await letterPdfStates(tracker.jobs, runs, logger)
  const { mailbox } = settings()
  const browser = await browserChoice(db)
  const stopped = await stoppedRequests(db)
  const reading = await mainResumeReading({
    kysely: db,
    workflowService: services.workflowService,
  })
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
          .select(['messageId', 'movesForward', 'kind'])
          .where('mailbox', '=', mailbox)
          .where('state', '=', 'review')
          .orderBy('sentAt')
          .execute()
      : [],
    offers: mailbox
      ? (
          await db
            .selectFrom('jobApplierMail')
            .select(['messageId', 'jobId'])
            .where('mailbox', '=', mailbox)
            .where('state', '=', 'filed')
            .where('kind', '=', 'offer')
            .where('direction', '=', 'received')
            .orderBy('sentAt')
            .execute()
        ).flatMap(({ messageId, jobId }) => (jobId ? [{ messageId, jobId }] : []))
      : [],
    drafts: await writtenDrafts(
      { kysely: db, logger, workflowService: services.workflowService },
      jobs.filter((job) => active(job) && !submitted(job)),
      paths,
      now,
    ),
    gates: await checkedGates(services, await openGates(runs)),
    replies: await repliesForPerson(db, services.workflowService),
    resume:
      reading.state === 'review' && reading.runId
        ? { runId: reading.runId, revision: reading.revision }
        : (reading.state === 'failed' || reading.state === 'no_text') &&
            reading.runId &&
            !justCutOff(await services.workflowService?.getRun(reading.runId), now)
          ? { runId: reading.runId, revision: reading.revision, unread: true }
          : null,
    readings: await jobsWithReading(db),
    studies: await studiesForPerson(db),
    rules: await rulesForPerson(db),
    setup: await readSetup(services),
    inbox: mailbox ? { mailbox, failed: !!inbox?.lastError } : null,
    browserProblem: browserProblem(browser),
    firstSteps: await firstSteps(db, tracker.jobs.length, now),
  }
}

type News = { runId: string; state: string; added: number; endedAt: number | null }
const justFound = ({ state, added, endedAt }: News, now: number) =>
  state === 'done' && added > 0 && (endedAt ?? 0) > now - day

/** The newest search for jobs, when it needs the person, gave up or has just found something. */
async function searchNews(db: Store, runs: Runs, run: JobSearchRun, now: number) {
  const { runId, stop, summary } = run
  if (justFound(run, now)) return { runId, stop, summary, added: run.added }
  // One that was cut off goes on by itself a few times first.
  const gaveUp = run.state === 'failed' && !(await cutOffSearch(db, runs))
  return run.state === 'needs_person' || gaveUp ? { runId, stop, summary } : null
}

async function clinicNews(db: Store, runs: Runs, now: number): Promise<Sources['clinics']> {
  const newest = await clinics.newestRun(runs)
  const run = newest && (await clinics.readRun(runs, newest))
  if (!run) return null
  const { runId, summary } = run
  // It is settled by searching again, so one from long ago is not worth a question any more.
  if (run.endedAt && run.endedAt < now - 7 * day) return null
  if (justFound({ ...run, added: run.added.length }, now))
    return { runId, summary, added: run.added.length }
  const gaveUp = run.state === 'failed' && !(await clinics.cutOffSearch(db, runs))
  return run.state === 'needs_person' || gaveUp ? { runId, summary } : null
}

/**
 * The tray's one feed. The Needs-you list is computed on every read and only its times are
 * stored. Working and Done are read beside it; a part that cannot be read is named as unknown.
 */
export async function actionItems(
  services: Services,
  now = Date.now(),
): Promise<z.infer<typeof ActionList>> {
  const { kysely: db, workflowRunService: runs, logger } = services
  const saved = await sources(services, now)
  const unknown: z.infer<typeof FeedPart>[] = []
  const read = async <T>(part: z.infer<typeof FeedPart>, from: () => Promise<T>, otherwise: T) => {
    try {
      return await from()
    } catch (error) {
      logger.warn(`The activity feed could not read ${part}.`, error)
      unknown.push(part)
      return otherwise
    }
  }
  const jobs = saved.jobs.filter((job) => !job.hiddenFromTracker)
  const requests: Workload['requests'] = new Map()
  for (const job of jobs)
    for (const { token } of job.requests)
      requests.set(
        token,
        await read('requests', () => requestStatus(db, { jobId: job.id, requestId: token }), null),
      )
  const config = settings()
  const news = await read(
    'updates',
    () => feed(db, { session: tray }, config, false, now - day),
    null,
  )
  const newest = runs && (await read('activity', () => newestRun(runs), null))
  const search = newest && (await read('activity', () => readRun(runs!, newest), null))
  saved.search = search && (await read('activity', () => searchNews(db, runs!, search, now), null))
  saved.clinics = runs && (await read('activity', () => clinicNews(db, runs, now), null))
  const paused = await read('pause', () => pauseState({ kysely: db }), null)
  const mailCheck = await read('mail', async () => (runs ? mailCheckRun(runs) : null), null)
  const known = {
    jobs: saved.jobs,
    setup: saved.setup,
    paused: !!paused && (paused.person || paused.update),
    mailRuns: !!mailCheck,
  }
  const activity = await read('activity', () => trackerActivity(db, jobs, runs), [])
  const working = workItems({
    ...{ jobs, setup: saved.setup, requests, activity, mailCheck },
    search: search?.state === 'running' ? search : null,
  })
  // While it is not known what works, a job could seem to stand still.
  if (!unknown.includes('activity') && !unknown.includes('requests'))
    saved.progress = await read(
      'activity',
      () => readProgress(services, jobs, working, now),
      undefined,
    )
  const workWaits = (await menuState(db)).waiting > 0
  const opened = await db
    .selectFrom(table)
    .select('itemKey')
    .where('seenMs', 'is not', null)
    .execute()
  const seen = new Set(opened.map(({ itemKey }) => itemKey))
  const open = listItems(saved).filter(({ key }) => !seen.has(key))
  return {
    items: (await stamp(db, open, now)).map((each) => {
      const job = saved.jobs.find(({ id }) => id === each.jobId)
      const { ask, how } = calls[each.kind]
      const lead = job && saved.boards[job.id]?.leads.find(({ id }) => each.focus === 'lead:' + id)
      return {
        ...each,
        ...{ notify: interrupts(each, workWaits), ask, how },
        text: sentence(each),
        title: job?.title ?? null,
        company: job?.company ?? null,
        ...(lead?.name && { contact: lead.name }),
      }
    }),
    working,
    done: news?.events ?? [],
    mail: { configured: !!config.mailbox, lastCheck: news?.lastCheck ?? 0 },
    checks: await read('activity', () => readChecks(services, known, now), []),
    paused,
    unknown: [...new Set(unknown)],
  }
}
