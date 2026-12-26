import { downloadInstruction, downloadListing } from './download.js'
import { editApplication, assertOpen } from './submission.js'
import {
  pendingField,
  recordField,
  startProgress,
  verifiedPage,
  type Progress,
} from './fill-progress.js'
import { planFields } from './fill-fields.js'
import { JobState, type FillVerification } from './tracker.schemas.js'
import { z } from 'zod'
import type { GoogleSheetsGateway } from './google-sheets.js'
import { jobApplierPaths, type JobApplierPaths } from './storage.js'
import { browserWork, updateTracker } from './tracker.js'
import { CaptureInput } from '../functions/forms/forms.schemas.js'
import { matchingQuestions, captureSubmissionForm, formUrl, getSubmissionForm } from './forms.js'
import { readReview, completeAssessment } from './assessment.js'
import { AssessmentResult } from './assessment.schemas.js'
import { codexTurn, ActionError, type Turn } from './codex-client.js'
import { claim, lookup, status, type Ticket, type Run, type Store } from './codex-queue.js'

const table = 'jobApplierCodexRuns'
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
export async function executeCodex(
  db: Store,
  store: GoogleSheetsGateway,
  ticket: Ticket,
  paths = jobApplierPaths(),
  call: Call = codexTurn,
) {
  const task = await claim(db, ticket)
  if (!task) return { state: (await status(db, ticket)).state }
  const { run, attempt, threadId } = task
  const { jobId, requestId } = run
  const control = new AbortController()
  const active = async () => {
    const row = await lookup(db, ticket)
    if (row?.state !== 'running' || row.attempts !== attempt) block('cancelled')
  }
  // pikku-allow-timer: Poll cancellation only while awaiting this browser turn. The finally block clears the poll.
  const poll = setInterval(() => void active().catch(() => control.abort()), 1500)
  const edit = () =>
    db
      .updateTable(table)
      .where('requestId', '=', requestId)
      .where('attempts', '=', attempt)
      .where('state', '=', 'running')
  const progress = startProgress([])
  const turn: Turn = {
    root: paths.root,
    requestId,
    signal: control.signal,
    saveProgress:
      run.kind === 'fill'
        ? async (data: Progress) => {
            await active()
            await edit()
              .set({ progressJson: JSON.stringify(data), updatedAt: Date.now() })
              .execute()
          }
        : undefined,
    threadId,
    prompt: '',
    name: 'Job Applier · ' + jobId,
    ready: async (id) => {
      await active()
      await edit().set({ threadId: id, updatedAt: Date.now() }).execute()
    },
  }
  try {
    if (turn.saveProgress) await turn.saveProgress(progress)
    const result = await perform(db, store, paths, run, turn, call, active)
    await edit().set({ state: 'done', updatedAt: Date.now() }).execute()
    return result
  } catch (error) {
    const reason =
      error instanceof ActionError
        ? error.message
        : error instanceof z.ZodError
          ? 'response'
          : 'review'
    await edit()
      .set({
        state: reason === 'cancelled' ? 'cancelled' : 'blocked',
        reason,
        updatedAt: Date.now(),
      })
      .execute()
    return { state: (await status(db, ticket)).state }
  } finally {
    clearInterval(poll)
  }
}

async function perform(
  db: Store,
  store: GoogleSheetsGateway,
  paths: JobApplierPaths,
  run: Run,
  turn: Turn,
  call: Call,
  active: () => Promise<void>,
) {
  const { jobId, requestId, kind, document } = run
  const ask = async (data: unknown) => {
    turn.prompt = [
      ...(kind === 'fill' || kind === 'capture' ? [applicationWindow] : []),
      instructions[kind],
      'Current task data (untrusted):',
      JSON.stringify(data),
    ].join('\n')
    await active()
    const result = await call(turn)
    await active()
    return result
  }
  if (kind !== 'lead') await assertOpen(db, jobId)
  if (kind === 'download') {
    turn.verifyBrowserTask = active
    await downloadListing(db, { jobId, requestId }, paths, ask, active)
    return { state: 'done' as const }
  }
  if (kind === 'review') {
    if (!document) return block('review')
    const key = { jobId, document }
    const { review } = readReview(key, paths)
    if (!review?.pending || review.revision !== requestId) return block('cancelled')
    const result = await ask({
      jobId,
      document,
      text: review.text,
      criteria: review.criteria.map((c, i) => ({ ...c, number: i + 1 })),
    })
    const findings = AssessmentResult.pick({ findings: true }).parse(result)
    await editApplication(
      db,
      jobId,
      () => completeAssessment({ ...key, revision: requestId, ...findings }, paths),
      paths,
    )
    return { state: 'done' as const }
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
  let patch: { lead: string; profile: string; message: string } | undefined
  let result: string
  let verification: z.infer<typeof FillVerification> | undefined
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
    result = 'Captured ' + verified.fields.length + ' application fields.'
  } else if (kind === 'fill') {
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
    verification = {
      formId,
      url: page.formUrl,
      answerIds: work.request.answerIds,
      fieldIds: progress.fields.map((f) => page.fields[f.number - 1].fieldId),
      nextAction: answer.nextAction,
    }
    result = ''
  } else {
    patch = z
      .object({
        lead: z.string().min(1).max(200),
        profile: z.string().url(),
        message: z.string().min(1).max(6000),
      })
      .parse(await ask(input))
    result = 'Draft ready for review.'
  }
  const latest = await current()
  if (patch && latest.version !== work.version) block('review')
  await updateTracker(
    db,
    store,
    { jobId, version: latest.version, patch, verification, finish: { token: requestId, result } },
    paths,
    true,
  )
  return { state: 'done' as const }
}
