import { z } from 'zod'
import type { StepHandler, StepServices } from '../providers/task-steps.js'
import {
  changeProgress,
  edit,
  goOn,
  isActive,
  lookup,
  type OwnedTurn,
  type Store,
} from './codex-queue.js'
import {
  FieldIssue,
  FieldReport,
  FillProgress,
  TurnTicket,
  type MovedFor,
} from './codex.schemas.js'
import { documentStates } from './applications.js'
import { planFields, withheldDocument } from './fill-fields.js'
import { pendingField, recordField, startProgress, type Progress } from './fill-progress.js'
import { formUrl, getSubmissionForm } from './forms.js'
import { jobApplierPaths } from './storage.js'
import { readPrivacyTerms } from './privacy-terms.js'
import { JobState } from './tracker.schemas.js'
import { browserWork } from './tracker.js'

/** Which browser has this request now. Saved before the work begins, for a restart. */
export async function placed(
  db: Store,
  turn: OwnedTurn,
  browser: 'background' | 'person',
  /** The app's own browser does not start, so the person's has an employer's form from the start. */
  instead = false,
) {
  await edit(db, turn).set({ browser }).execute()
  if (instead) await movesFor(db, turn, 'browser')
}

/**
 * Saves why a request goes to the person's browser. False once it was moved or cancelled. `anew`
 * forgets what was entered, in the same change, so that the form begins again from the start.
 */
export async function movesFor(
  db: Store,
  turn: OwnedTurn,
  why: z.infer<typeof MovedFor>,
  anew = false,
) {
  const row = await edit(db, turn)
    .where('reason', 'is', null)
    .where('movedFor', 'is', null)
    .set({
      ...(why === 'humanCheck' ? { movedFor: why } : { reason: why }),
      ...(anew ? { progressJson: null } : {}),
    })
    .returning('requestId')
    .executeTakeFirst()
  return Boolean(row)
}

/**
 * Marks a click on a form before it is made, so that one cut off in the middle counts as a page
 * that may have been sent. What it returns takes the page that followed: only one that is still the
 * form takes the mark away again.
 */
export async function clickBegins(db: Store, context: unknown) {
  const turn = TurnTicket.parse(context)
  const mark = (sent: 0 | 1) => edit(db, turn).set({ mayBeSent: sent, updatedAt: Date.now() })
  const first = await mark(1).where('mayBeSent', '=', 0).returning('requestId').executeTakeFirst()
  return async (sameForm: boolean) => {
    if (!sameForm) await mark(1).execute()
    else if (first) await mark(0).execute()
  }
}

const Start = z.object({ url: z.string().url() })
/** What one field takes. A file has no answer beside it. */
export const Assignment = z.object({
  file: z.string().optional(),
  answer: z.unknown().optional(),
})
/** Tells the worker to stop. It gives the reason back as its own answer. */
const refuse = (blocked: 'review' | 'tab') => ({ stop: true, blocked })

/** The form, its approved answers and what goes in each field, from saved records only. */
export async function fillWork(
  { kysely, catalogSheets }: StepServices,
  { jobId, requestId }: Pick<OwnedTurn, 'jobId' | 'requestId'>,
  paths = jobApplierPaths(),
) {
  const work = await browserWork(kysely, catalogSheets, { jobId, token: requestId }, paths)
  const { kind, formId, answerIds } = work.request
  if (kind !== 'fill' || !formId) throw new Error('Not a form request')
  // Read for each field: once the person no longer agrees, nothing more is entered in their name.
  const privacy = await readPrivacyTerms(kysely)
  if (!privacy.agreeToPrivacyTerms && work.answers.some((a) => a.origin === 'privacySetting'))
    throw new Error('Consent withdrawn')
  const page = await getSubmissionForm(catalogSheets, jobId, formId, paths)
  const { dataJson } = await kysely
    .selectFrom('jobApplierApplications')
    .select('dataJson')
    .where('jobId', '=', jobId)
    .executeTakeFirstOrThrow()
  const job = JobState.parse(JSON.parse(dataJson))
  const documents = documentStates(jobId, job, paths)
  return { work, page, formId, answerIds, job, documents, agreedAt: privacy.changedAt }
}

/**
 * Why the app itself would give out no more answers for this form, whatever the browser. Nothing
 * while the saved form, its answers, the consent and the documents are as they were approved.
 */
export async function refusal(
  services: StepServices,
  turn: OwnedTurn,
  paths = jobApplierPaths(),
): Promise<string | undefined> {
  try {
    const { work, page, documents, agreedAt } = await fillWork(services, turn, paths)
    const withheld = withheldDocument(page, documents)
    if (withheld) return withheld
    for (const plan of planFields(page, work, documents, paths, agreedAt).values()) await plan()
    return page.formUrl.includes('[redacted]') ? 'tab' : undefined
  } catch {
    return 'recordsChanged'
  }
}

/** A repeated report, such as one whose reply was lost, changes nothing. */
const alreadyRecorded = (progress: Progress, { number, state }: z.infer<typeof FieldReport>) =>
  progress.fields.some((f) => f.number === number && f.state === state)

async function nextAssignment(services: StepServices, turn: OwnedTurn, input?: { url: string }) {
  const { work, page, documents, agreedAt } = await fillWork(services, turn)
  const plans = planFields(page, work, documents, jobApplierPaths(), agreedAt)
  if (input && (formUrl(input.url) !== page.formUrl || page.formUrl.includes('[redacted]')))
    return refuse('tab')
  // Only the first call starts the sequence. A later one gets the field that is still open.
  const progress = await changeProgress(services.kysely, turn, (saved) => {
    if (input && !saved.fields.length) Object.assign(saved, startProgress([...plans.keys()]))
  })
  if (!progress) return refuse('review')
  const field = pendingField(progress)
  if (!field) return { done: true }
  const { number, attempts } = field
  const plan = plans.get(number)
  if (!plan) return refuse('review')
  const action = await plan()
  if (!(await isActive(services.kysely, turn))) return refuse('review')
  const { observedLabel, label } = page.fields[number - 1]
  return {
    number,
    attempt: attempts,
    ...(attempts > 1 ? { waitSeconds: attempts - 1 } : {}),
    label: observedLabel ?? label,
    action,
  }
}

/** The form's address, and what goes in the field that is open now. */
export async function openField(services: StepServices, context: unknown) {
  const turn = TurnTicket.parse(context)
  const { work, page, documents } = await fillWork(services, turn)
  const row = await lookup(services.kysely, turn)
  const progress = FillProgress.safeParse(JSON.parse(row?.progressJson ?? 'null')).data
  const number = progress && pendingField(progress)?.number
  const plan = number ? planFields(page, work, documents, jobApplierPaths()).get(number) : undefined
  if (!number || !plan) return { url: page.formUrl, field: null }
  // One file for each field of this request, however often the page is asked.
  const key = `file:${turn.requestId}:${number}`
  const { file, answer } = Assignment.parse(await plan())
  const written = ['text', 'textarea', 'email', 'tel', 'url'].includes(page.fields[number - 1].kind)
  return { url: page.formUrl, field: { key, file, answer, written } }
}

/**
 * Hands out one field at a time. Every call reads the saved form, its approved answers and the
 * saved progress again, so nothing is assigned twice, whatever happened between two calls.
 */
export const formSteps: StepHandler = {
  tools: [
    {
      name: 'approved_form_answers',
      description:
        'Start the approved field sequence once after verifying the visible application. Returns one assignment. If it returns stop, do nothing more and answer with its blocked reason.',
      inputSchema: {
        type: 'object',
        properties: { url: { type: 'string' } },
        required: ['url'],
        additionalProperties: false,
      },
    },
    {
      name: 'report_form_field',
      description:
        'Report the current field after checking it. Returns the next assignment, done or stop. Never send values.',
      inputSchema: {
        type: 'object',
        properties: {
          number: { type: 'integer' },
          state: { type: 'string', enum: FieldReport.shape.state.options },
          issue: { type: 'string', enum: FieldIssue.options },
        },
        required: ['number', 'state'],
        additionalProperties: false,
      },
    },
  ],
  async answer(services, context, { name, input }) {
    try {
      const turn = TurnTicket.parse(context)
      if (!(await isActive(services.kysely, turn))) return refuse('review')
      if (name === 'approved_form_answers')
        return await nextAssignment(services, turn, Start.parse(input))
      if (name !== 'report_form_field') return refuse('review')
      const report = FieldReport.parse(input)
      // Saved first: what is on the page stays known even if no further field can be given.
      const saved = await changeProgress(services.kysely, turn, (progress) => {
        if (!alreadyRecorded(progress, report)) recordField(progress, report)
      })
      return saved ? await nextAssignment(services, turn) : refuse('review')
    } catch {
      // A changed answer, form or document, or a call out of turn. Its text may be private.
      return refuse('review')
    }
  },
}

/** What a turn's own thread reports, and when its work is no longer wanted. */
export function turnThread(
  db: Store,
  turn: OwnedTurn,
  title: string,
  fill: boolean,
  verify = async () => {
    if (!(await isActive(db, turn))) throw new Error('cancelled')
  },
) {
  const { jobId, requestId, attempt } = turn
  return {
    title,
    turn: { jobId, requestId, attempt },
    async opened(threadId: string) {
      await verify()
      await edit(db, turn).set({ threadId, updatedAt: Date.now() }).execute()
    },
    verify,
    acted: fill ? (issue?: string) => fieldActivity(db, turn, issue) : undefined,
  }
}

/** What the browser reported between two field reports. */
async function fieldActivity(db: Store, turn: OwnedTurn, issue?: string) {
  await changeProgress(db, turn, (progress) => {
    const field = pendingField(progress)
    const known = FieldIssue.safeParse(issue).data
    if (known && field) field.issue = known
    progress.activityAt = Date.now()
  })
}

export { TurnTicket as Turn, goOn }
/** Whether a saved turn still wants its answer. */
export const turnWanted = isActive
