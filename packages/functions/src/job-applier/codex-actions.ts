import {
  askForListing,
  archiveListing,
  checkListing,
  downloadInstruction,
  listingReceived,
} from './download.js'
import { refuseInPreview } from '../lib/preview.js'
import { editApplication, assertOpen } from './submission.js'
import { withheldDocument } from './fill-fields.js'
import { pendingField, verifiedPage } from './fill-progress.js'
import { fillWork, turnThread } from './form-steps.js'
import { z } from 'zod'
import { jobApplierPaths, type JobApplierPaths } from './storage.js'
import { browserWork, updateTracker } from './tracker.js'
import { JobState } from './tracker.schemas.js'
import { FormCapture } from '../schemas/forms/forms.schemas.js'
import { captureSubmissionForm, getSubmissionForm } from './forms.js'
import {
  assessmentAnswer,
  assessmentData,
  assessmentInstruction,
  completeAssessment,
  readReview,
  taskPrompt,
} from './assessment.js'
import { AssessmentResult, AssessmentView } from './assessment.schemas.js'
import { Blocked } from '../providers/contract.js'
import {
  ProviderError,
  checkTask,
  clearTask,
  collectTask,
  pinnedProvider,
  startTask,
} from '../providers/registry.js'
import { linkedIn } from './browser-steps.js'
import { useBrowser } from './use-browser.js'
import { bindSteps, type StepServices } from '../providers/task-steps.js'
import { taskQueue } from '../providers/task-queue.js'
import { ActionError } from './codex-client.js'
import {
  FieldIssue,
  FillProgress,
  type AfterCheck,
  type AssignedTurn,
  type StartedTurn,
  type WaitsFor,
} from './codex.schemas.js'
import {
  beginFill,
  changeProgress,
  edit,
  isActive,
  lookup,
  openTurn,
  settle,
  type OwnedTurn,
  type Ticket,
  type Run,
  type Store,
} from './codex-queue.js'

type Assigned = z.infer<typeof AssignedTurn>
type Started = z.infer<typeof StartedTurn>
const block = (why: string): never => {
  throw new ActionError(why)
}
const instructions = {
  download: downloadInstruction,
  capture:
    'Capture only. Find the matching employer application. If missing and application is supplied, use that exact application URL in the browser. If neither is available, open the exact listing URL provided in the browser and follow only its verified external application link to page one. Stop on auth, closed posting or ambiguity. Verify employer AND role (not another job at this company). Do not fill or advance. Read all visible fields in order, including optional and conditional ones and file uploads, using only field metadata, never answers. Do not copy tokens or private values. Include cover-letter upload or text fields and surrounding labels. Return {"url":"exact HTTPS application URL without tracking or secrets","company":"observed employer","title":"observed role","fields":[{"label":"exact prompt","kind":"text|textarea|email|tel|url|number|date|select|multiselect|radio|checkbox|file|other","required":false,"context":"","options":[]}]}. Use one valid kind per field. Never omit a field, infer the answer or include a value.',
  fill: [
    'Verify the exact application URL, company, job and page fields. Reuse the matching tab or open the exact provided URL there if missing. Never refresh a partially filled form. Stop on mismatch.',
    'Call approved_form_answers once with the visible URL. It returns ONE field. For each assignment verify the original label, type, choices and blank state. Enter only the supplied answer or file. The user authorizes the listed PDF uploads and every supplied answer. An assignment with `consent` agrees to this employer’s privacy or data storage terms: it is the user’s own consent, given in Job Applier in the way and at the time it states, so enter it and do not ask again. For a single checkbox a supplied Yes means tick it. Give no other consent and accept no other terms: leave every box without a supplied answer as it is. Never use resume autofill. Verify each filename and wait until the employer finishes processing (no pending spinner, enabled Replace or Delete). A delayed upload must never be attached a second time. Recheck at intervals under 30 seconds. On the specific browser error "Allow access to file URLs" report issue fileAccess, never a generic permission failure. Keep going with the other fields. Do not change settings.',
    'Use ONE field per browser tool call. Never loop over fields in a browser tool. Limit each tool call to at most 3 interactions. For native upload verify the exact file path selection, then separately confirm the picker selection and Open button. Cancel a failed picker before continuing. On an error, report it promptly, wait for the retry assignment and any waitSeconds it gives, and inspect the field again. Retry only if it is still blank. If already correct, report existing. Do not overwrite or duplicate. Verify before declaring filled. For a multiselect check every requested choice.',
    'After each field call report_form_field with number and state filled, existing, or error plus an issue code. It returns the next assignment, including retries. Continue until done. If either call returns stop, touch nothing more and return {"blocked":reason} with its blocked reason. No values in reports. For a human check, such as a CAPTCHA or Turnstile, follow the rules for it that you were given above. Where they tell you to stop, stop and do not fill in the rest. Where they tell you to leave the check alone and go on, it does not make the form incomplete. When done, inspect all required fields, uploads, validation errors and the last action. Never advance or submit. Keep this tab open. Return {"review":true,"valid":boolean,"nextAction":"submit"|"next"|"unknown","humanCheck":boolean} with valid true only for a complete form, and humanCheck true when a human check is still open.',
  ].join(' '),
  lead: 'Use a signed-in LinkedIn tab to verify a relevant hiring contact at this employer. Draft a brief factual message, no claim of submission unless the supplied applied date confirms it. Never send or connect. Return {"lead":"name","profile":"https://www.linkedin.com/in/...","message":"draft"}.',
  review: assessmentInstruction,
}
// Pikku stores a failed step's message, so it only ever holds a short reason.
async function withReason<T>(work: () => Promise<T>) {
  try {
    return await work()
  } catch (error) {
    if (error instanceof ActionError) throw error
    // Something may have been entered, so it counts as an interrupted turn.
    if (error instanceof ProviderError)
      throw new ActionError(error.error.effects === 'possible' ? 'interrupted' : error.code)
    const safe = new ActionError(error instanceof z.ZodError ? 'response' : 'review')
    if (error instanceof Error) safe.name = error.name
    throw safe
  }
}
const checkActive = (db: Store, turn: OwnedTurn) => async () => {
  if (!(await isActive(db, turn))) block('cancelled')
}

/** Works under a signal that a person's cancel aborts. */
async function untilCancelled<T>(
  active: () => Promise<void>,
  work: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const control = new AbortController()
  // pikku-allow-timer: Pikku can't signal a running step, so a cancel is polled only while this turn is live. The finally block clears it.
  const poll = setInterval(() => void active().catch(() => control.abort()), 1500)
  try {
    return await work(control.signal)
  } finally {
    clearInterval(poll)
  }
}

/** The review this request asked for, while it is still the current one. */
async function openReview(db: Store, { jobId, requestId }: Ticket, paths: JobApplierPaths) {
  const row = await lookup(db, { jobId, requestId })
  const document = AssessmentView.shape.document.safeParse(row?.document).data
  if (!document) return block('review')
  const { review } = readReview({ jobId, document }, paths)
  return review?.pending && review.revision === requestId ? review : block('cancelled')
}

/** The assistant that has this request. A later run for the same request stays with it. */
export const requestProvider = (db: Store, { requestId }: Ticket) =>
  withReason(() => pinnedProvider(db, requestId))

type Open = { services: StepServices; turn: OwnedTurn; paths: JobApplierPaths }
type Ask = {
  data: unknown
  title?: string
  /** The tracker version a draft was written for. */
  version?: number
}
type Kind = {
  /** What to ask, or nothing when the app already has the answer. */
  ask(open: Open): Promise<Ask | undefined>
  schema: (open: Open) => z.ZodType | Promise<z.ZodType>
  /** Checks an answer against the saved records and saves it. It may run again. */
  save(open: Open, answer: () => Promise<unknown>, started: Started): Promise<void>
}

/** An answer of this shape, or the worker's own reason for stopping. */
const orBlocked = (schema: z.ZodType) => z.union([Blocked, schema])

const Capture = FormCapture.extend({ company: z.string(), title: z.string() })
const Filled = z.object({
  review: z.literal(true),
  valid: z.boolean(),
  nextAction: z.enum(['next', 'submit', 'unknown']),
  humanCheck: z.boolean().optional(),
})
const Lead = z.object({
  lead: z.string().min(1).max(200),
  profile: z.string().url(),
  message: z.string().min(1).max(6000),
})

/** The browser request while it is still wanted, and what every prompt says about its job. */
async function pending({ services: { kysely, catalogSheets }, turn, paths }: Open, kind: string) {
  const { jobId, requestId } = turn
  const work = await browserWork(kysely, catalogSheets, { jobId, token: requestId }, paths)
  if (work.request.kind !== kind) return block('cancelled')
  const row = await kysely
    .selectFrom('jobApplierApplications')
    .select('dataJson')
    .where('jobId', '=', jobId)
    .executeTakeFirstOrThrow()
  const { applied } = JobState.parse(JSON.parse(row.dataJson))
  const { title, company, url, application, version } = work
  return {
    work,
    data: { jobId, title, company, url, application, applied },
    title: 'Job Applier · ' + company + ' · ' + title + ' · ' + jobId,
    version,
  }
}

/** Saves a browser result and removes its request in one tracker change. */
async function finish(
  { services: { kysely, catalogSheets }, turn, paths }: Open,
  change: Pick<Parameters<typeof updateTracker>[2], 'patch' | 'verification'>,
  result: string,
) {
  const { jobId, requestId } = turn
  const { version } = await browserWork(kysely, catalogSheets, { jobId, token: requestId }, paths)
  const data = { jobId, version, ...change, finish: { token: requestId, result } }
  await updateTracker(kysely, catalogSheets, data, paths, true)
}

const sameName = (a: string, b: string, ending = /$^/) => {
  const norm = (s: string) =>
    s
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, ' ')
      .trim()
      .replace(ending, '')
  return norm(a) === norm(b)
}

const kinds: Record<Run['kind'], Kind> = {
  download: {
    async ask({ services, turn, paths }) {
      const data = await askForListing(services.kysely, turn, paths)
      return data && { data }
    },
    schema: () => orBlocked(z.object({ saved: z.boolean() })),
    async save({ services: { kysely }, turn, paths }, answer) {
      // What the app received decides. Without it, the answer says why.
      if (!(await listingReceived(kysely, turn, paths))) await answer()
      await checkListing(kysely, turn, paths)
      await archiveListing(kysely, turn, paths, checkActive(kysely, turn))
    },
  },

  capture: {
    async ask(open) {
      const { data, title } = await pending(open, 'capture')
      return { data, title }
    },
    schema: () => orBlocked(Capture),
    async save(open, answer) {
      const { services, turn, paths } = open
      const { catalogSheets: store } = services
      const { data } = await pending(open, 'capture')
      const { company, title, ...capture } = (await answer()) as z.infer<typeof Capture>
      if (
        !sameName(title, data.title) ||
        !sameName(company, data.company, / (?:gmbh|inc|llc|ltd)$/) ||
        (data.application && new URL(data.application).origin !== new URL(capture.url).origin)
      )
        block('tab')
      const { jobId } = turn
      const { formId } = await editApplication(
        services.kysely,
        jobId,
        () => captureSubmissionForm(store, { jobId, capture }, paths),
        paths,
      )
      const { fields } = await getSubmissionForm(store, jobId, formId, paths)
      if (fields.length !== capture.fields.length) block('review')
      await finish(open, {}, 'Captured ' + fields.length + ' application fields.')
    },
  },

  fill: {
    async ask(open) {
      const { data, title } = await pending(open, 'fill')
      const { page, job } = await fillWork(open.services, open.turn, open.paths)
      if (job.applied || job.status === 'Applied') return block('review')
      const fields = page.fields.map(
        ({ label, observedLabel, kind, required, context, options }, index) => ({
          number: index + 1,
          label: observedLabel ?? label,
          kind,
          required,
          context,
          options,
        }),
      )
      return { data: { ...data, application: page.formUrl, fields }, title }
    },
    schema: () => orBlocked(Filled),
    async save(open, answer) {
      const { valid, nextAction, humanCheck } = (await answer()) as z.infer<typeof Filled>
      const { page, formId, answerIds, documents } = await fillWork(
        open.services,
        open.turn,
        open.paths,
      )
      const row = await lookup(open.services.kysely, open.turn)
      const progress = FillProgress.parse(JSON.parse(row?.progressJson ?? 'null'))
      const withheld = withheldDocument(page, documents)
      const entered = progress.fields.every(({ state }) => ['filled', 'existing'].includes(state))
      if (withheld && entered) return block(withheld)
      const required = page.fields.flatMap((f, i) => (f.required ? [i + 1] : []))
      if (!verifiedPage(progress, required, nextAction, valid) || nextAction === 'unknown')
        return block(
          progress.fields.some((f) => f.state === 'error' && f.issue === 'fileAccess')
            ? 'fileAccess'
            : 'incomplete',
        )
      const fieldIds = progress.fields.map((f) => page.fields[f.number - 1].fieldId)
      const verification = {
        formId,
        url: page.formUrl,
        answerIds,
        fieldIds,
        nextAction,
        humanCheck,
      }
      await finish(open, { verification }, '')
    },
  },

  lead: {
    async ask(open) {
      const { data, title, version } = await pending(open, 'lead')
      return { data, title, version }
    },
    schema: () => orBlocked(Lead),
    async save(open, answer, { version }) {
      const patch = (await answer()) as z.infer<typeof Lead>
      // The draft never replaces what was changed in the tracker meanwhile.
      if ((await pending(open, 'lead')).version !== version) block('review')
      await finish(open, { patch }, 'Draft ready for review.')
    },
  },

  review: {
    ask: async (open) => ({
      data: assessmentData(await openReview(open.services.kysely, open.turn, open.paths)),
    }),
    schema: async (open) =>
      assessmentAnswer(await openReview(open.services.kysely, open.turn, open.paths)),
    async save({ services: { kysely }, turn, paths }, answer) {
      const { jobId, document, revision } = await openReview(kysely, turn, paths)
      const { findings } = (await answer()) as Pick<z.infer<typeof AssessmentResult>, 'findings'>
      await editApplication(
        kysely,
        jobId,
        () => completeAssessment({ jobId, document, revision, findings }, paths),
        paths,
      )
    },
  },
}

/** Hands a request to its assistant. This step is never repeated, and a fill is begun once. */
export function startTurn(
  services: StepServices,
  turn: Assigned,
  runId: string,
  paths = jobApplierPaths(),
): Promise<Started> {
  const { kysely: db } = services
  return withReason(async () => {
    refuseInPreview()
    const opened = await openTurn(db, turn)
    if (!opened) return block('cancelled')
    if (opened.begun) return block('interrupted')
    const { movedFor, waitsFor } = (await lookup(db, turn))!
    if (waitsFor) return block(waitsFor)
    const { kind } = opened.run
    const open = { services, turn, paths }
    if (kind !== 'lead') await assertOpen(db, turn.jobId)
    const asked = await kinds[kind].ask(open)
    if (!asked) return turn
    const fill = kind === 'fill'
    const active = checkActive(db, turn)
    if (fill && !(await beginFill(db, turn))) return block('interrupted')
    await active()
    const { jobId, requestId, attempt } = turn
    const address = Address.safeParse(asked.data).data ?? {}
    const browser = {
      capability: fill ? ('browser.act' as const) : ('browser.read' as const),
      deadlineMs: (fill ? 15 : 10) * 60_000,
      steps: fill ? bindSteps(services, 'form', { jobId, requestId, attempt }) : undefined,
      linkedin: kind === 'lead' || linkedIn(address.application || (address.url ?? '')),
      thread: {
        ...turnThread(db, turn, asked.title ?? 'Job Applier · ' + jobId, fill, active),
        // A thread keeps the instructions of the browser it was started for.
        id: movedFor ? undefined : opened.threadId,
      },
    }
    const text = { capability: 'text' as const, deadlineMs: 5 * 60_000 }
    const schema = await kinds[kind].schema(open)
    await untilCancelled(active, async (signal) => {
      const request = {
        taskId: requestId,
        runId,
        prompt: taskPrompt(instructions[kind], asked.data),
        schema,
        effort: 'medium' as const,
        tools: [],
        signal,
      }
      if (kind === 'review') return startTask(db, { ...request, ...text }, turn.provider)
      return useBrowser(services, { ...request, ...browser }, turn.provider, !!movedFor)
    })
    return { ...turn, version: asked.version }
  })
}

/** The page this work begins on. */
const Address = z.object({ url: z.string().nullish(), application: z.string().nullish() })

/** Whether there is an answer or a failure to save, or nobody wants it any more. */
export async function turnDone(db: Store, turn: Assigned) {
  if (!(await isActive(db, turn))) return true
  return ['ready', 'failed'].includes((await turnTask(db, turn)).state)
}
/** Whether it ended only because its browser could not do it, and so goes on in another. */
export async function turnMoves(db: Store, turn: Assigned) {
  const task = await turnTask(db, turn)
  return task.state === 'failed' && task.error.code === 'no_browser'
}
const turnTask = (db: Store, { requestId: taskId, provider }: Assigned) =>
  checkTask(db, { taskId, provider })

const Checked = z.object({ humanCheck: z.literal(true) })
const checkRounds = ['1', '2', '3', '4', '5']

/**
 * Decides what a human check on an application page leads to. In Job Applier's own browser the same
 * request goes to the person's, without asking them. There it waits until they did the check. It
 * is asked again only while the saved records show that nothing was sent. Pikku may repeat this.
 */
export function afterCheck(
  services: StepServices,
  turn: Assigned,
): Promise<z.infer<typeof AfterCheck>> {
  const { kysely: db } = services
  const { requestId: taskId, provider } = turn
  return withReason(async () => {
    const none = { next: 'none' as const, rounds: [] }
    const row = await lookup(db, turn)
    if (!row || (row.kind !== 'fill' && row.kind !== 'capture')) return none
    if (!(await isActive(db, turn))) return none
    const again = async (next: 'again' | 'wait') => {
      await clearTask(db, { taskId, provider })
      await taskQueue(db).reopen(taskId)
      return { next, rounds: checkRounds }
    }
    // Decided before, by an attempt of this step that died.
    if (row.waitsFor) return again('wait')
    if (row.movedFor && row.browser === 'background') return again('again')
    if (row.mayBeSent || (await turnTask(db, turn)).state !== 'ready') return none
    const value = await collectTask(
      db,
      { taskId, provider },
      orBlocked(row.kind === 'fill' ? Filled : Capture),
    )
    const stop = Blocked.safeParse(value).data?.blocked
    const background = row.browser === 'background'
    // In the person's browser an open check inside a filled form is simply what is left to do.
    if (background && (stop === 'humanCheck' || Checked.safeParse(value).success)) {
      await edit(db, turn).set({ movedFor: 'humanCheck', progressJson: null }).execute()
      return again('again')
    }
    const entered = FillProgress.safeParse(JSON.parse(row.progressJson ?? 'null')).data?.fields
    const unopened = stop === 'browser' && row.movedFor && !entered?.length
    if (background || (stop !== 'humanCheck' && !unopened)) return none
    const waitsFor: z.infer<typeof WaitsFor> = unopened ? 'browser' : 'humanCheck'
    await edit(db, turn).set({ waitsFor, progressJson: null }).execute()
    return again('wait')
  })
}

/** Local records only, so Pikku may repeat it: the answer stays until it is saved. */
export function saveTurn(services: StepServices, turn: Started, paths = jobApplierPaths()) {
  const { kysely: db } = services
  return withReason(async () => {
    const row = await lookup(db, turn)
    // Every round is used up, and the person's part is still open.
    if (row?.waitsFor && (await isActive(db, turn))) return block(row.waitsFor)
    if (row && (await isActive(db, turn)) && !(await resultSaved(db, turn, paths))) {
      const kind = kinds[row.kind as Run['kind']]
      const open = { services, turn, paths }
      const answer = async () => {
        const task = { taskId: turn.requestId, provider: turn.provider }
        const value = await collectTask(db, task, await kind.schema(open))
        const stopped = Blocked.safeParse(value).data
        if (!stopped) return value
        // The same rule as for a turn that was cut off: only the person can tell what went in.
        const sent = row.mayBeSent || stopped.blocked === 'mayBeSent'
        return block(sent ? 'interrupted' : stopped.blocked)
      }
      await kind.save(open, answer, turn)
    }
    const saved = await resultSaved(db, turn, paths)
    await dropTask(db, turn)
    return settle(db, turn, { saved, reason: 'review' })
  })
}

/** Withdraws a request's task and deletes its text. */
export async function dropTask(db: Store, { requestId }: Ticket) {
  const task = await taskQueue(db).read(requestId)
  if (task) await clearTask(db, { taskId: requestId, provider: task.provider })
}

/** Whether the result is already in the app's own records, so nothing is left to do. */
export async function resultSaved(db: Store, ticket: Ticket, paths = jobApplierPaths()) {
  const { jobId, requestId } = ticket
  const row = await lookup(db, ticket)
  if (!row || row.reason === 'cancelled') return false
  if (row.kind === 'review') {
    const { document } = { document: AssessmentView.shape.document.safeParse(row.document).data }
    const review = document && readReview({ jobId, document }, paths).review
    return !!review && review.revision === requestId && !review.pending
  }
  if (row.kind === 'download') {
    const job = await db
      .selectFrom('jobApplierJobs')
      .select('archived')
      .where('jobId', '=', jobId)
      .executeTakeFirst()
    return !!job?.archived
  }
  // Saving a result and removing its request are one tracker change.
  const job = await db
    .selectFrom('jobApplierApplications')
    .select('dataJson')
    .where('jobId', '=', jobId)
    .executeTakeFirst()
  return (
    !!job && !JobState.parse(JSON.parse(job.dataJson)).requests.some((r) => r.token === requestId)
  )
}
