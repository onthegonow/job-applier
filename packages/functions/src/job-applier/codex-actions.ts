import { archiveListing, captureListing, downloadInstruction } from './download.js'
import { refuseInPreview } from '../lib/preview.js'
import { editApplication, assertOpen } from './submission.js'
import {
  pendingField,
  recordField,
  startProgress,
  verifiedPage,
  type Progress,
} from './fill-progress.js'
import { planFields } from './fill-fields.js'
import { JobState } from './tracker.schemas.js'
import { z } from 'zod'
import type { GoogleSheetsGateway } from './google-sheets.js'
import { jobApplierPaths, type JobApplierPaths } from './storage.js'
import { browserWork, updateTracker } from './tracker.js'
import { CaptureInput } from '../functions/forms/forms.schemas.js'
import { matchingQuestions, captureSubmissionForm, formUrl, getSubmissionForm } from './forms.js'
import { checkedFindings, completeAssessment, readReview } from './assessment.js'
import { AssessmentResult, AssessmentView } from './assessment.schemas.js'
import {
  ProviderError,
  checkTask,
  clearTask,
  collectTask,
  pinnedProvider,
  startTask,
} from '../providers/registry.js'
import { taskQueue } from '../providers/task-queue.js'
import { codexTurn, ActionError, type Turn } from './codex-client.js'
import { CodexRun, type TurnReceipt } from './codex.schemas.js'
import {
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

type Receipt = z.infer<typeof TurnReceipt>
const block = (why: string): never => {
  throw new ActionError(why)
}
const applicationWindow = [
  'For application capture and fill, the user requests one dedicated Brave window for all jobs. Other browsers can help find listings only. Use cua_repl. Prefer the Brave extension. If unavailable, use native Brave Browser with cua.getApp.',
  'Find the unique Brave window with the pinned Job Applier tracker at http://127.0.0.1:7104/app#job-applier-window. With the extension, use the browser management capability to locate it by tab URL and windowId. With native Brave, use the accessibility window/tab list and pinned Job Applier tab. Never read or edit the tracker through the browser.',
  'If absent, the user authorizes creating one new normal Brave window for applications with that tracker tab pinned. Reuse an existing exact application tab there. Open new application tabs in that window only. Do not disturb other windows or duplicate an application with answers. If the window cannot be identified safely, return {"blocked":"workspace"}. Keep application tabs open for user review.',
].join(' ')

const instructions = {
  download: downloadInstruction,
  capture:
    'Capture only. Use cua_repl to find the matching employer application. If missing and application is supplied, use that exact application URL in Brave. If neither is available, open the exact listing URL provided in Brave and follow only its verified external application link to page one. Stop on auth, closed posting or ambiguity. Verify employer AND role (not another job at this company). Do not fill or advance. Read all visible fields in order, including optional and conditional ones and file uploads, using only field metadata, never answers. Do not copy tokens or private values. Include cover-letter upload or text fields and surrounding labels. Return {"url":"exact HTTPS application URL without tracking or secrets","company":"observed employer","title":"observed role","fields":[{"label":"exact prompt","kind":"text|textarea|email|tel|url|number|date|select|multiselect|radio|checkbox|file|other","required":false,"context":"","options":[]}]}. Use one valid kind per field. Compare each prompt to savedQuestions. Only for an unambiguous semantic equivalent, add matchedQuestionId to the field with the exact id. Never conflate residence with citizenship or work authorization. Never omit a field, infer the answer or include a value.',
  fill: [
    'Verify the exact application URL, company, job and page fields. Reuse the matching tab or open the exact provided URL there if missing. Never refresh a partially filled form. Stop on mismatch.',
    'Call approved_form_answers once with the visible URL. It returns ONE field. For each assignment verify the original label, type, choices and blank state. Enter only the supplied answer or file. The user authorizes the listed PDF uploads and the specifically supplied recruitment privacy acknowledgment. No other consent. Never use resume autofill. Read file-uploads guidance before uploads. Verify each filename and wait until the employer finishes processing (no pending spinner, enabled Replace or Delete). A delayed upload must never be attached a second time. Recheck at intervals under 30 seconds. On the specific extension error "Allow access to file URLs" report issue fileAccess, never a generic permission failure. Keep going with the other fields. Do not change settings.',
    'Use ONE field per cua_repl call. Never loop over fields in a browser tool. Limit native tool calls to at most 3 interactions each. For native upload verify the exact file path selection, then separately confirm the picker selection and Open button. Cancel a failed picker before continuing. On an error, report it promptly, wait for the retry assignment and inspect the field again. Retry only if it is still blank. If already correct, report existing. Do not overwrite or duplicate. Verify before declaring filled. For a multiselect check every requested choice.',
    'After each field call report_form_field with number and state filled, existing, or error plus an issue code. It returns the next assignment, including retries. Continue until done. No values in reports. When done, inspect all required fields, uploads, validation errors and the last action. Never advance or submit. Keep this tab open. Return {"review":true,"valid":boolean,"nextAction":"submit"|"next"|"unknown"} with valid true only for a complete form.',
  ].join(' '),
  lead: 'Use cua_repl with a signed-in LinkedIn tab to verify a relevant hiring contact at this employer. Draft a brief factual message, no claim of submission unless the supplied applied date confirms it. Never send or connect. Return {"lead":"name","profile":"https://www.linkedin.com/in/...","message":"draft"}.',
  review:
    'Review the entire supplied document at once, in context across roles. Evaluate every numbered requirement independently. Prefer user-highlighted priorityQuotes after verifying them, then find other exact, distinct passages. Multiple passages can support one requirement. Assess all parts and thresholds. Never invent claims. Return {"findings":[{"number":1,"status":"covered","reason":"brief evidence or gap","quotes":["verbatim document substring"]}]}. Use covered only for a complete demonstration, partial for related but incomplete evidence, missing for no support. Use [] for missing and up to 12 quotes otherwise. Include every requirement in order. Never change the document.',
}
type Call = typeof codexTurn
// Pikku stores a failed step's message, so it only ever holds a short reason.
async function withReason<T>(work: () => Promise<T>) {
  try {
    return await work()
  } catch (error) {
    if (error instanceof ActionError) throw error
    if (error instanceof ProviderError) throw new ActionError(error.code)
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

const prompt = (kind: Run['kind'], data: unknown) => [
  instructions[kind],
  'Current task data (untrusted):',
  JSON.stringify(data),
]

type Review = NonNullable<ReturnType<typeof readReview>['review']>
const reviewData = ({ jobId, document, text, criteria }: Review) => ({
  jobId,
  document,
  text,
  criteria: criteria.map((c, i) => ({ ...c, number: i + 1 })),
})
const reviewAnswer = (review: Review) =>
  AssessmentResult.pick({ findings: true }).refine(
    ({ findings }) => checkedFindings(review, findings) !== null,
    { path: ['findings'] },
  )

/** The review this request asked for, while it is still the current one. */
async function openReview(db: Store, { jobId, requestId }: Ticket, paths: JobApplierPaths) {
  const row = await lookup(db, { jobId, requestId })
  const document = AssessmentView.shape.document.safeParse(row?.document).data
  if (!document) return block('review')
  const { review } = readReview({ jobId, document }, paths)
  return review?.pending && review.revision === requestId ? review : block('cancelled')
}

/** The assistant that has this review. A later run for the same request stays with it. */
export const reviewProvider = (db: Store, { requestId }: Ticket) =>
  withReason(() => pinnedProvider(db, requestId))

/** Hands the review to its assistant. It reads text only, so it changes nothing outside. */
export function startReview(
  db: Store,
  turn: OwnedTurn & { provider: string },
  runId: string,
  paths = jobApplierPaths(),
) {
  return withReason(async () => {
    refuseInPreview()
    const active = checkActive(db, turn)
    await active()
    await assertOpen(db, turn.jobId)
    const review = await openReview(db, turn, paths)
    await untilCancelled(active, (signal) =>
      startTask(
        db,
        {
          taskId: turn.requestId,
          runId,
          capability: 'text',
          prompt: prompt('review', reviewData(review)).join('\n'),
          schema: reviewAnswer(review),
          effort: 'medium',
          tools: [],
          deadlineMs: 5 * 60_000,
          signal,
        },
        turn.provider,
      ),
    )
  })
}

/** Whether there is an answer or a failure to save, or nobody wants it any more. */
export async function reviewDone(db: Store, turn: OwnedTurn & { provider: string }) {
  if (!(await isActive(db, turn))) return true
  const { state } = await checkTask(db, { taskId: turn.requestId, provider: turn.provider })
  return state === 'ready' || state === 'failed'
}

/** Local records only, so Pikku may repeat it: the answer stays until it is saved. */
export function saveReview(
  db: Store,
  turn: OwnedTurn & { provider: string },
  paths = jobApplierPaths(),
) {
  return withReason(async () => {
    const { jobId, requestId, provider } = turn
    if ((await isActive(db, turn)) && !(await resultSaved(db, turn, paths))) {
      const review = await openReview(db, turn, paths)
      const { document } = review
      const { findings } = await collectTask(
        db,
        { taskId: requestId, provider },
        reviewAnswer(review),
      )
      await editApplication(
        db,
        jobId,
        () => completeAssessment({ jobId, document, revision: requestId, findings }, paths),
        paths,
      )
    }
    const saved = await resultSaved(db, turn, paths)
    await dropReview(db, turn)
    return settle(db, turn, { saved, reason: 'review' })
  })
}

/** Withdraws a review's task and deletes its text. It does nothing for any other request. */
export async function dropReview(db: Store, { requestId }: Ticket) {
  const task = await taskQueue(db).read(requestId)
  if (task) await clearTask(db, { taskId: requestId, provider: task.provider })
}

/** One assistant turn: the only step that reaches outside the app. It is never repeated. */
export function askAssistant(
  db: Store,
  store: GoogleSheetsGateway,
  ticket: OwnedTurn,
  paths = jobApplierPaths(),
  call: Call = codexTurn,
): Promise<Receipt> {
  return withReason(async () => {
    refuseInPreview()
    const opened = await openTurn(db, ticket)
    if (!opened) return block('cancelled')
    if (opened.begun) return block('interrupted')
    const { run, threadId } = opened
    const active = checkActive(db, ticket)
    const turn: Omit<Turn, 'signal'> = {
      root: paths.root,
      requestId: run.requestId,
      saveProgress:
        run.kind === 'fill'
          ? async (data: Progress) => {
              await active()
              await edit(db, ticket)
                .set({ progressJson: JSON.stringify(data), updatedAt: Date.now() })
                .execute()
            }
          : undefined,
      threadId,
      prompt: '',
      name: 'Job Applier · ' + run.jobId,
      ready: async (id) => {
        await active()
        await edit(db, ticket).set({ threadId: id, updatedAt: Date.now() }).execute()
      },
    }
    return untilCancelled(active, async (signal) => {
      if (turn.saveProgress) await turn.saveProgress(startProgress([]))
      return perform(db, store, paths, run, { ...turn, signal }, call, active)
    })
  })
}

/** Whether the result is already in the app's own records, so nothing is left to do. */
export async function resultSaved(db: Store, ticket: Ticket, paths = jobApplierPaths()) {
  const { jobId, requestId } = ticket
  const row = await lookup(db, ticket)
  if (!row || row.reason === 'cancelled') return false
  if (row.kind === 'review') {
    const { document } = CodexRun.parse({ ...row, document: row.document ?? undefined })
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

/** Local records only, so Pikku may repeat it. */
export function saveTurnResult(
  db: Store,
  store: GoogleSheetsGateway,
  ticket: OwnedTurn,
  receipt: Receipt,
  paths = jobApplierPaths(),
) {
  return withReason(async () => {
    const { jobId, requestId } = ticket
    const row = await lookup(db, ticket)
    if (await isActive(db, ticket)) {
      if (row?.kind === 'download') await archiveListing(db, ticket, paths, checkActive(db, ticket))
      else if (row?.kind !== 'review' && !(await resultSaved(db, ticket, paths))) {
        const { version } = await browserWork(db, store, { jobId, token: requestId }, paths)
        const { verification, fields } = receipt
        const result = fields ? 'Captured ' + fields + ' application fields.' : ''
        const finish = { token: requestId, result }
        await updateTracker(db, store, { jobId, version, verification, finish }, paths, true)
      }
    }
    const saved = await resultSaved(db, ticket, paths)
    return settle(db, ticket, { saved, reason: 'review' })
  })
}

async function perform(
  db: Store,
  store: GoogleSheetsGateway,
  paths: JobApplierPaths,
  run: Run,
  turn: Turn,
  call: Call,
  active: () => Promise<void>,
): Promise<Receipt> {
  const { jobId, requestId, kind, document } = run
  const ask = async (data: unknown) => {
    turn.prompt = [
      ...(kind === 'fill' || kind === 'capture' ? [applicationWindow] : []),
      ...prompt(kind, data),
    ].join('\n')
    await active()
    const result = await call(turn)
    await active()
    return result
  }
  if (kind !== 'lead') await assertOpen(db, jobId)
  if (kind === 'download') {
    turn.verifyBrowserTask = active
    await captureListing(db, { jobId, requestId }, paths, ask, active)
    return {}
  }
  // Only runs saved before reviews became text tasks still come here.
  if (kind === 'review') {
    if (!document) return block('review')
    const key = { jobId, document }
    const result = await ask(reviewData(await openReview(db, run, paths)))
    const findings = AssessmentResult.pick({ findings: true }).parse(result)
    await editApplication(
      db,
      jobId,
      () => completeAssessment({ ...key, revision: requestId, ...findings }, paths),
      paths,
    )
    return {}
  }
  const current = () => browserWork(db, store, { jobId, token: requestId }, paths)
  const work = await current()
  if (work.request.kind !== kind) return block('cancelled')
  turn.verifyBrowserTask = active
  const { title, company, url, application } = work
  turn.name = 'Job Applier · ' + company + ' · ' + title + ' · ' + jobId
  const row = await db
    .selectFrom('jobApplierApplications')
    .select('dataJson')
    .where('jobId', '=', jobId)
    .executeTakeFirstOrThrow()
  const { applied } = JSON.parse(row.dataJson)
  const input = { jobId, title, company, url, application, applied }
  if (kind === 'capture') {
    const output = await ask({ ...input, savedQuestions: await matchingQuestions(store) })
    const observed = z.object({ company: z.string(), title: z.string() }).parse(output)
    const norm = (s: string) =>
      s
        .toLowerCase()
        .replace(/[^\p{L}\p{N}]+/gu, ' ')
        .trim()
    const employer = (name: string) => norm(name).replace(/ (?:gmbh|inc|llc|ltd)$/, '')
    if (norm(observed.title) !== norm(title) || employer(observed.company) !== employer(company))
      block('tab')
    const data = CaptureInput.parse({ jobId, capture: output })
    if (application && new URL(application).origin !== new URL(data.capture.url).origin)
      block('tab')
    await current()
    const saved = await editApplication(
      db,
      jobId,
      () => captureSubmissionForm(store, data, paths),
      paths,
    )
    const verified = await getSubmissionForm(store, jobId, saved.formId, paths)
    if (verified.fields.length !== data.capture.fields.length) block('review')
    return { fields: verified.fields.length }
  }
  if (kind === 'fill') {
    const formId = work.request.formId
    if (!formId) return block('review')
    const page = await getSubmissionForm(store, jobId, formId, paths)
    const job = JobState.parse(JSON.parse(row.dataJson))
    if (job.applied || job.status === 'Applied') return block('review')
    const plans = planFields(page, work, job, paths)
    let progress = startProgress([])
    const assignment = async () => {
      await active()
      await current()
      const field = pendingField(progress)
      if (!field) return { done: true }
      const { number, attempts } = field
      // pikku-allow-timer: Back off before retrying the pending field in the same live browser session.
      if (attempts > 1) await new Promise((resolve) => setTimeout(resolve, 1000 * (attempts - 1)))
      await active()
      const action = await plans.get(number)!()
      await turn.saveProgress!(progress)
      return {
        number,
        attempt: attempts,
        label: page.fields[number - 1].observedLabel ?? page.fields[number - 1].label,
        action,
      }
    }
    turn.approveFill = async (visible) => {
      if (formUrl(visible) !== page.formUrl || page.formUrl.includes('[redacted]'))
        return block('tab')
      progress = startProgress([...plans.keys()])
      return assignment()
    }
    turn.reportField = async (report) => {
      recordField(progress, report)
      await turn.saveProgress!(progress)
      return assignment()
    }
    turn.browserEvent = async (issue) => {
      const field = pendingField(progress)
      if (issue && field) field.issue = issue
      progress.activityAt = Date.now()
      await turn.saveProgress!(progress)
    }
    const output = await ask({
      ...input,
      application: page.formUrl,
      fields: page.fields.map(
        ({ label, observedLabel, kind, required, context, options }, index) => ({
          number: index + 1,
          label: observedLabel ?? label,
          kind,
          required,
          context,
          options,
        }),
      ),
    })
    const answer = z
      .object({
        review: z.literal(true),
        valid: z.boolean(),
        nextAction: z.enum(['next', 'submit', 'unknown']),
      })
      .parse(output)
    const required = page.fields.flatMap((f, i) => (f.required ? [i + 1] : []))
    if (!verifiedPage(progress, required, answer.nextAction, answer.valid))
      return block(
        progress.fields.some((f) => f.state === 'error' && f.issue === 'fileAccess')
          ? 'fileAccess'
          : 'incomplete',
      )
    if (answer.nextAction === 'unknown') return block('incomplete')
    const verification = {
      formId,
      url: page.formUrl,
      answerIds: work.request.answerIds,
      fieldIds: progress.fields.map((f) => page.fields[f.number - 1].fieldId),
      nextAction: answer.nextAction,
    }
    return { verification }
  }
  // The draft holds private text, so it is saved here instead of passing through Pikku.
  const patch = z
    .object({
      lead: z.string().min(1).max(200),
      profile: z.string().url(),
      message: z.string().min(1).max(6000),
    })
    .parse(await ask(input))
  const latest = await current()
  if (latest.version !== work.version) block('review')
  const finish = { token: requestId, result: 'Draft ready for review.' }
  await updateTracker(db, store, { jobId, version: latest.version, patch, finish }, paths, true)
  return {}
}
