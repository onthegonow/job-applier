import {
  chooseAnswer,
  clear,
  compatible,
  contactKey,
  couldFill,
  fillable,
  normalize,
  personalValue,
  safeAnswerValue,
  secrets,
  sensitive,
  usableAnswer,
  type Choice,
  type Contact,
  type Kind,
  type Level,
  type Revision,
  type Source,
  type Target,
} from './answer-match.js'
import { asksPrivacyTerms, privacyAnswer } from './privacy-terms.js'
import { editorSnapshot, hasEditor, jobRegion, renderDraft } from './drafts.js'
import { resumeContact } from './resume-contact.js'
import { BadRequestError, ConflictError, NotFoundError, PayloadTooLargeError } from '#pikku/error'
import { join } from 'node:path'
import type { z } from 'zod'
import type {
  AnswerInput,
  AnswerSuggestion,
  CaptureInput,
  FormDetail,
  FormField,
  FormSummary,
  QuestionEditInput,
  QuestionTableRow,
} from '../schemas/forms/forms.schemas.js'
import type { GoogleSheetsGateway, SheetUpdate } from './google-sheets.js'
import {
  digest,
  jobApplierPaths,
  loadCatalog,
  loadJob,
  lockedApplication,
  pathExists,
  readPrivate,
  writePrivate,
} from './storage.js'

const coverPattern =
  /\b(?:cover[\s-]*letter|motivation(?:al)? letter|letter of motivation|anschreiben|lettre de motivation)\b/i
export function isCoverLetterField({
  kind,
  observedQuestion,
  context,
}: {
  kind: Kind
  observedQuestion: string
  context?: string
}) {
  return (
    ['file', 'text', 'textarea', 'url'].includes(kind) &&
    coverPattern.test([observedQuestion, context].join(' ')) &&
    !/\b(?:do not (?:accept|submit|attach|upload|include|send)|don’t (?:accept|submit|attach|upload|include|send)|don't (?:accept|submit|attach|upload|include|send)|cannot|no cover letter(?:s)? (?:accepted|allowed)|not accepted|not permitted|not allowed|not supported)\b/i.test(
      [observedQuestion, context].join(' '),
    )
  )
}

export const QuestionsTab = 'Application Submission Questions'
export const QuestionHeaders = [
  'Question ID',
  'Question',
  'Field type',
  'Options',
  'Job IDs',
  'Form IDs',
  'Form URLs',
  'Local HTML files',
  'Answer status',
  'Approved reusable answer',
  'Last seen',
  'Classification',
  'Question context',
  'Form occurrences',
  'Answer history',
]
type Capture = z.infer<typeof CaptureInput>
type Occurrence = {
  jobId: string
  formId: string
  position: number
  required: boolean
  capturedAt: string
  observedLabel?: string
  observedOptions?: string[]
  observedContext?: string
  /** The person took this answer as it was approved before. */
  binding?: { state: 'draft' | 'approved'; changedAt: string; sourceId: string }
  /** The saved question that asks the same, as the assistant found or as `binding` uses it. */
  match?: { questionId: string; answerId: string; targetVersion: string }
}
type Question = {
  row: number
  id: string
  version: string
  label: string
  kind: Kind
  options: string[]
  jobs: string[]
  forms: string[]
  urls: string[]
  files: string[]
  answerStatus: string
  reusable: string
  seen: string
  level: Level
  context: string
  occurrences: Occurrence[]
  history: Revision[]
}

const hash = (data: unknown): string => digest(JSON.stringify(data))
const identifiers = /^[a-f0-9]{64}$/
const unique = <T>(values: T[]): T[] => [...new Set(values)]
const privateUrlSegment = /[\w.+-]+@[\w.-]+\.[a-z]{2,}|\b[A-Za-z0-9_.-]{64,}\b/i

function redacted(text: string): string {
  return clear(text.replace(new RegExp(personalValue.source, 'gi'), '[redacted]'))
}

function classification(label: string, context: string, kind: Kind): Level {
  if (kind === 'file' || secrets.test(label + ' ' + context)) return 'blocked'
  if (sensitive.test(label + ' ' + context)) return 'sensitive'
  if (
    /\b(?:salary|pay|sponsor|work authori[sz]|visa|notice period|start date|relocat|this role|this company|this position|why us|how did you hear|office location|preferred location)\w*/i.test(
      label,
    )
  )
    return 'job-specific'
  if (/^which best describes your current working style[?]?$/i.test(normalize(label)))
    return 'professional'
  if (contactKey(label)) return 'contact'
  if (
    /^(?:first name|last name|surname|full name|name|email(?: address)?|phone(?: number)?|mobile(?: number)?|linkedin(?: url| profile)?|home address|address|postcode|zip code|city|country)$/i.test(
      normalize(label),
    ) ||
    ['email', 'tel'].includes(kind)
  )
    return 'contact'
  if (
    /\b(?:years? of experience|years?.{0,30}experience|professional experience|technical skills|programming language|certification|portfolio|github|work samples|language proficiency|language skills|education|degree|leadership example|product experience)\b/i.test(
      label,
    )
  )
    return 'professional'
  return 'job-specific'
}

export function formUrl(url: string): string {
  const clean = new URL(url)
  if (clean.protocol !== 'https:' || clean.username || clean.password)
    throw new BadRequestError('Use an HTTPS application form URL.')
  clean.hash = ''
  const stable = new URLSearchParams()
  for (const [key, value] of clean.searchParams) {
    if (/^(?:gh_jid|jobId|job_id|requisitionId)$/i.test(key) && /^\d{1,24}$/.test(value))
      stable.set(key, value)
  }
  clean.search = stable.toString()
  const pieces = clean.pathname.split('/')
  const sensitivePath = /^(?:auth|oauth|session|token|secret|verify|invite|signed)\b/i
  clean.pathname = pieces
    .map((piece, index) => {
      let decoded: string
      try {
        decoded = decodeURIComponent(piece)
      } catch {
        decoded = piece
      }
      return sensitivePath.test(pieces[index - 1] ?? '') || privateUrlSegment.test(decoded)
        ? '[redacted]'
        : piece
    })
    .join('/')
  return clean.href
}

function jsonArray<T>(cell: string | undefined): T[] {
  if (!cell) return []
  try {
    const value: unknown = JSON.parse(cell)
    if (Array.isArray(value)) return value as T[]
  } catch {
    // Refuse to overwrite malformed Sheets data with an empty list.
  }
  throw new ConflictError('Review the malformed submission form data in the tracker.')
}

function sheetText(cell: unknown): string {
  return typeof cell === 'string' || typeof cell === 'number' || typeof cell === 'boolean'
    ? String(cell)
    : ''
}

async function table(
  sheets: GoogleSheetsGateway,
  tab: string,
  headers: string[],
): Promise<unknown[][]> {
  const end = String.fromCharCode(64 + headers.length)
  const rows = await sheets.read(`'${tab}'!A1:${end}`)
  if (headers.some((header, index) => rows[0]?.[index] !== header)) {
    throw new ConflictError(`Verify the column headers on the ${tab} tab.`)
  }
  return rows.slice(1)
}

const initialQuestionVersion = (id: string) => hash([id, 'initial'])

function occurrenceRecord(raw: string, id: string): { version: string; entries: Occurrence[] } {
  if (!raw) return { version: initialQuestionVersion(id), entries: [] }
  try {
    const parsed: unknown = JSON.parse(raw)
    if (Array.isArray(parsed))
      return { version: initialQuestionVersion(id), entries: parsed as Occurrence[] }
    const envelope = parsed as { version: string; entries: Occurrence[] } | null
    if (envelope && identifiers.test(envelope.version) && Array.isArray(envelope.entries))
      return envelope
  } catch {
    // Refuse to overwrite malformed Sheets data with an empty list.
  }
  throw new ConflictError('Review the malformed submission form occurrences in the tracker.')
}

function questionSignature(label: string, kind: Kind, context: string, options: string[]): string {
  return hash([normalize(label), kind, normalize(context), options.map(normalize).sort()])
}

async function questions(sheets: GoogleSheetsGateway): Promise<Question[]> {
  const rows = await table(sheets, QuestionsTab, QuestionHeaders)
  const parsed = rows.flatMap<Question>((cells, index) => {
    const [
      id,
      label,
      kind,
      options,
      jobs,
      forms,
      urls,
      files,
      answerStatus,
      reusable,
      seen,
      _level,
      context,
      occurrences,
      revisions,
    ] = cells.map(sheetText)
    if (cells.some((cell) => Boolean(sheetText(cell).trim())) && (!id || !identifiers.test(id))) {
      throw new Error('Review the question IDs in the submission sheet before writing.')
    }
    const details = occurrenceRecord(occurrences, id)
    return id
      ? [
          {
            row: index + 2,
            id,
            version: details.version,
            label,
            kind: kind as Kind,
            options: jsonArray(options),
            jobs: jsonArray(jobs),
            forms: jsonArray(forms),
            urls: jsonArray(urls),
            files: jsonArray(files),
            answerStatus: answerStatus ?? '',
            reusable: reusable ?? '',
            seen: seen ?? '',
            level: classification(label, context ?? '', kind as Kind),
            context: context ?? '',
            occurrences: details.entries,
            history: jsonArray(revisions),
          },
        ]
      : []
  })
  if (new Set(parsed.map((row) => row.id)).size !== parsed.length) {
    throw new ConflictError('Merge duplicate question IDs in the submission sheet before writing.')
  }
  return parsed
}

function questionUpdate(q: Question): SheetUpdate {
  if (
    q.history.some(
      (revision) =>
        revision.answer !== null &&
        (q.level === 'blocked' ||
          q.level === 'sensitive' ||
          !usableAnswer(revision.answer, q.level)),
    )
  ) {
    throw new Error(
      'Review the restricted answer history in the tracker before writing this question.',
    )
  }
  const reusable = currentAnswer(q, 'global', '')
  q.reusable =
    q.level === 'professional' &&
    reusable?.state === 'approved' &&
    usableAnswer(reusable.answer, q.level)
      ? Array.isArray(reusable.answer)
        ? reusable.answer.join(', ')
        : reusable.answer
      : ''
  const revisions = JSON.stringify(q.history)
  const occurrences = JSON.stringify({ version: q.version, entries: q.occurrences })
  if (
    [
      revisions,
      occurrences,
      JSON.stringify(q.options),
      JSON.stringify(q.urls),
      JSON.stringify(q.forms),
      JSON.stringify(q.files),
      JSON.stringify(q.jobs),
    ].some((cell) => cell.length > 49_500)
  ) {
    throw new PayloadTooLargeError(
      'This question has reached the Google Sheets cell limit. Preserve existing history before adding records.',
    )
  }
  return {
    range: `'${QuestionsTab}'!A${q.row}:O${q.row}`,
    values: [
      [
        q.id,
        q.label,
        q.kind,
        JSON.stringify(q.options),
        JSON.stringify(q.jobs),
        JSON.stringify(q.forms),
        JSON.stringify(q.urls),
        JSON.stringify(q.files),
        q.answerStatus,
        q.reusable,
        q.seen,
        q.level,
        q.context,
        occurrences,
        revisions,
      ],
    ],
  }
}

function escape(text: string): string {
  return text.replace(
    /[&<>"']/g,
    (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]!,
  )
}

const archiveRelative = (id: string) => `local/submission-forms/${id}.html`
const archiveFile = (id: string, paths: ReturnType<typeof jobApplierPaths>) =>
  join(paths.root, archiveRelative(id))

function inertHtml(
  fields: Pick<z.infer<typeof FormField>, 'label' | 'context' | 'options' | 'required' | 'kind'>[],
  url: string,
): string {
  const rows = fields.map(
    (field) =>
      `<li><strong>${escape(field.label)}</strong>` +
      ` <small>${escape(field.kind)}${field.required ? ' · Required' : ''}</small>` +
      (field.context ? `<p>${escape(field.context)}</p>` : '') +
      (field.options.length
        ? `<ul>${field.options.map((option) => `<li>${escape(option)}</li>`).join('')}</ul>`
        : '') +
      '</li>',
  )
  return (
    '<!doctype html><html lang="en"><meta charset="utf-8">' +
    "<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; form-action 'none'; base-uri 'none'\">" +
    '<meta name="referrer" content="no-referrer"><title>Application form</title><article>' +
    `<h1>Application form</h1><p>${escape(url)}</p><ol>${rows.join('')}</ol></article></html>`
  )
}

export async function captureSubmissionForm(
  sheets: GoogleSheetsGateway,
  data: Capture,
  paths = jobApplierPaths(),
) {
  loadJob(data.jobId, paths)
  const url = formUrl(data.capture.url)
  const fields = data.capture.fields.map((field, position) => {
    const label = redacted(field.label) || `Unlabeled ${field.kind} field ${position + 1}`
    const context = redacted(field.context ?? '')
    const options = unique((field.options ?? []).map(redacted).filter(Boolean))
    const id = questionSignature(label, field.kind, context, options)
    const level = classification(label, context, field.kind)
    return {
      label,
      context,
      options,
      kind: field.kind,
      required: field.required,
      id,
      level,
    }
  })
  const baseId = hash([url, fields.map((field) => [field.id, field.required])])
  return lockedApplication(join(paths.local, 'submission-forms'), async () => {
    const all = await questions(sheets)
    const prior = formEntries(all, data.jobId, baseId)
    const variant = prior.some(
      ({ q, entry }, i) =>
        fields[i]?.label !== (entry.observedLabel ?? q.label) ||
        fields[i]?.context !== (entry.observedContext ?? q.context) ||
        JSON.stringify(fields[i]?.options) !== JSON.stringify(entry.observedOptions ?? q.options),
    )
    const formId = variant
      ? hash([baseId, fields.map((f) => [f.label, f.context, f.options])])
      : baseId
    const file = archiveRelative(formId)
    const byId = new Map(all.map((q) => [q.id, q]))
    const aliases = new Map(
      all.flatMap((q) =>
        [
          q.label,
          ...q.occurrences.flatMap((item) => (item.observedLabel ? [item.observedLabel] : [])),
        ].map((label) => [questionSignature(label, q.kind, q.context, q.options), q] as const),
      ),
    )
    let nextRow = all.reduce((last, q) => Math.max(last, q.row + 1), 2)
    const now = new Date().toISOString()
    const changed = new Set<Question>()
    const capturedBefore = all.some((q) =>
      q.occurrences.some((item) => item.formId === formId && item.jobId === data.jobId),
    )
    fields.forEach((field, position) => {
      let q = byId.get(field.id) ?? aliases.get(field.id)
      if (!q) {
        q = {
          ...field,
          version: initialQuestionVersion(field.id),
          row: nextRow++,
          jobs: [],
          forms: [],
          urls: [],
          files: [],
          answerStatus: '',
          reusable: '',
          seen: now,
          occurrences: [],
          history: [],
        }
        byId.set(q.id, q)
      }
      if (!q.forms.includes(formId)) {
        q.forms.push(formId)
        q.urls.push(url)
        q.files.push(file)
      }
      if (!q.jobs.includes(data.jobId)) q.jobs.push(data.jobId)
      if (
        !q.occurrences.some(
          (item) =>
            item.formId === formId && item.jobId === data.jobId && item.position === position,
        )
      ) {
        q.occurrences.push({
          jobId: data.jobId,
          formId,
          position,
          required: field.required,
          capturedAt: now,
          observedLabel: field.label,
          observedContext: field.context,
          observedOptions: field.options,
        })
      }
      q.seen = now
      changed.add(q)
    })
    await sheets.write([...changed].map(questionUpdate))
    const target = archiveFile(formId, paths)
    if (!pathExists(target)) writePrivate(target, inertHtml(fields, url))
    return { formId, formUrl: url, duplicate: capturedBefore, questionCount: changed.size }
  })
}

function formEntries(all: Question[], jobId: string, formId?: string) {
  return all
    .flatMap((q) =>
      q.occurrences
        .filter((entry) => entry.jobId === jobId && (!formId || entry.formId === formId))
        .map((entry) => ({ q, entry })),
    )
    .sort((a, b) => a.entry.position - b.entry.position)
}

function summary(id: string, entries: ReturnType<typeof formEntries>): z.infer<typeof FormSummary> {
  const { q, entry } = entries[0]
  return {
    formId: id,
    formUrl: q.urls[q.forms.indexOf(id)] ?? '',
    localHtmlFile: archiveRelative(id),
    capturedAt: entry.capturedAt,
    fieldCount: entries.length,
  }
}

export async function listSubmissionForms(sheets: GoogleSheetsGateway, jobId: string) {
  const entries = formEntries(await questions(sheets), jobId)
  return unique(entries.map((row) => row.entry.formId))
    .map((formId) =>
      summary(
        formId,
        entries.filter((row) => row.entry.formId === formId),
      ),
    )
    .sort((a, b) => b.capturedAt.localeCompare(a.capturedAt))
}

function latest(
  values: Revision[],
  questionId: string,
  scope: Revision['scope'],
  jobId: string,
): Revision | undefined {
  return values
    .filter(
      (row) =>
        row.questionId === questionId &&
        row.scope === scope &&
        (scope === 'global' || row.sourceJobId === jobId),
    )
    .sort((a, b) => b.revision - a.revision)[0]
}

function currentAnswer(q: Question, scope: Revision['scope'], jobId: string): Revision | undefined {
  return latest(
    q.history.filter((row) => (row.questionVersion ?? initialQuestionVersion(q.id)) === q.version),
    q.id,
    scope,
    jobId,
  )
}

type Job = {
  company: string
  client?: string
  location?: string
  review?: { location?: string; market?: string }
}
type Jobs = Record<string, Job>

/** A question as one job's form asked it. */
function targetOf(q: Question, entry: Occurrence | undefined, jobId: string, jobs: Jobs): Target {
  const job = jobs[jobId]
  return {
    id: q.id,
    level: q.level,
    kind: q.kind,
    label: entry?.observedLabel ?? q.label,
    context: entry?.observedContext ?? q.context,
    options: entry?.observedOptions ?? q.options,
    jobId,
    company: job?.company ?? '',
    client: job?.client,
    location: job?.location || job?.review?.location || job?.review?.market || '',
  }
}

/** Every answer the person gave and did not take back, newest first. */
function answerSources(all: Question[], jobs: Jobs): Source[] {
  return all
    .flatMap((q) => {
      if (q.level === 'blocked' || q.level === 'sensitive') return []
      const given = [
        currentAnswer(q, 'global', ''),
        ...q.jobs.map((id) => currentAnswer(q, 'job', id)),
      ]
      return given.flatMap((revision) => {
        if (!revision || revision.state === 'revoked' || !usableAnswer(revision.answer, q.level))
          return []
        const jobId = revision.sourceJobId ?? ''
        const entry = q.occurrences.find((each) => each.jobId === jobId)
        return [{ asked: targetOf(q, entry, jobId, jobs), revision }]
      })
    })
    .sort((a, b) => b.revision.changedAt.localeCompare(a.revision.changedAt))
}

/** The top of the main résumé that this job uses. */
function contactFor(jobId: string, paths: ReturnType<typeof jobApplierPaths>): Contact {
  const job = loadCatalog(paths)[jobId]
  if (!job) return {}
  const region = jobRegion(jobId, job, paths) === 'EU' ? 'eu' : 'us'
  if (!hasEditor(region, paths.root)) return {}
  const { template, fields } = editorSnapshot(region, paths.root)
  return resumeContact(renderDraft(template, fields))
}

// An answer that was accepted as it was approved before. It stays when that one is edited later,
// and goes when the person takes that one back.
function boundAnswer(q: Question, entry: Occurrence, all: Question[]): Revision | undefined {
  const binding = entry.binding
  const link = entry.match
  if (!binding || !link || link.targetVersion !== q.version || binding.sourceId !== link.answerId)
    return
  const from = all.find((each) => each.id === link.questionId)
  const source = from?.history.find((each) => each.answerId === link.answerId)
  if (
    !from ||
    !source ||
    (source.questionVersion ?? initialQuestionVersion(from.id)) !== from.version
  )
    return
  if (currentAnswer(from, source.scope, source.sourceJobId ?? '')?.state === 'revoked') return
  const answer = compatible({ ...q, options: entry.observedOptions ?? q.options }, source.answer)
  if (!answer) return
  return {
    questionId: q.id,
    questionVersion: q.version,
    questionText: entry.observedLabel ?? q.label,
    answerId: link.answerId,
    linkedQuestionId: link.questionId,
    scope: 'job',
    sourceJobId: entry.jobId,
    formId: entry.formId,
    state: binding.state,
    changedAt: binding.changedAt,
    revision: source.revision,
    answer,
  }
}
const mappedQuestion = (q: Question, { match }: Occurrence) =>
  match?.targetVersion === q.version ? match.questionId : undefined

/** What this job's own answer is, also one that was taken back. It goes before every other. */
const ownAnswer = (q: Question, entry: Occurrence, all: Question[]) =>
  entry.binding ? boundAnswer(q, entry, all) : currentAnswer(q, 'job', entry.jobId)

/** Everything that decides which earlier answer a field gets. */
type Known = { all: Question[]; jobs: Jobs; sources: Source[]; contact: Contact }
async function known(
  sheets: GoogleSheetsGateway,
  all: Question[],
  jobId: string,
  paths: ReturnType<typeof jobApplierPaths>,
): Promise<Known> {
  const clients = (await sheets.clients?.()) ?? {}
  const jobs: Jobs = Object.fromEntries(
    Object.entries(loadCatalog(paths)).map(([id, job]) => [id, { ...job, client: clients[id] }]),
  )
  return { all, jobs, sources: answerSources(all, jobs), contact: contactFor(jobId, paths) }
}
function earlierAnswer(q: Question, entry: Occurrence, { jobs, sources, contact }: Known) {
  if (acceptsLetter(q, entry)) return
  const target = targetOf(q, entry, entry.jobId, jobs)
  return chooseAnswer(target, sources, contact, mappedQuestion(q, entry))
}
const acceptsLetter = (q: Question, entry: Occurrence) =>
  isCoverLetterField({
    kind: q.kind,
    observedQuestion: entry.observedLabel ?? q.label,
    context: q.context,
  })

type Suggestion = z.infer<typeof AnswerSuggestion>
function shown(q: Question, choice: Choice, jobs: Jobs): Suggestion {
  const revision = choice.source?.revision
  const kept = revision?.scope === 'global' && choice.source?.asked.id === q.id
  return {
    from: choice.from,
    company: jobs[revision?.sourceJobId ?? '']?.company ?? '',
    sourceLabel: choice.source?.asked.label ?? '',
    answerId: revision?.answerId,
    answer: choice.answer,
    scope: revision?.scope ?? 'job',
    requiresReview: !(kept && choice.from === 'approved' && q.level === 'professional'),
    look: choice.look,
    sourceJobId: revision?.sourceJobId ?? null,
  }
}
function suggestion(q: Question, entry: Occurrence, facts: Known): Suggestion | undefined {
  const own = ownAnswer(q, entry, facts.all)
  // What the person took back stays empty.
  if (entry.binding && !own) return
  if (!own) {
    const choice = earlierAnswer(q, entry, facts)
    return choice && shown(q, choice, facts.jobs)
  }
  if (own.state !== 'approved' || ['blocked', 'sensitive'].includes(q.level)) return
  const answer = compatible({ ...q, options: entry.observedOptions ?? q.options }, own.answer)
  const source = { asked: targetOf(q, entry, entry.jobId, facts.jobs), revision: own }
  if (answer) return shown(q, { from: 'approved', answer, source, look: null }, facts.jobs)
}

/** The fields of a job that no answer was given for, with what earlier answers offer for each. */
function unanswered(jobId: string, facts: Known) {
  return formEntries(facts.all, jobId).flatMap(({ q, entry }) => {
    const target = targetOf(q, entry, jobId, facts.jobs)
    if (entry.binding || ownAnswer(q, entry, facts.all)) return []
    if (!fillable(target) || acceptsLetter(q, entry)) return []
    return [{ q, entry, target, choice: earlierAnswer(q, entry, facts) }]
  })
}
/** The newest questions, so that the task stays short. */
const mostCompared = 200
const shortId = (entry: Occurrence) => hash([entry.formId, entry.position]).slice(0, 12)

/**
 * How many fields of a job earlier answers fill, and for the ones they do not, the questions to
 * compare. Only the words of questions are in it, never an answer.
 */
export async function savedAnswersFor(
  sheets: GoogleSheetsGateway,
  jobId: string,
  paths = jobApplierPaths(),
) {
  const facts = await known(sheets, await questions(sheets), jobId, paths)
  const fields = unanswered(jobId, facts)
  const open = fields.filter(({ choice }) => !choice)
  const words = ({ label, context, kind }: Target) => ({ label, context, kind })
  const saved = new Map<string, ReturnType<typeof words> & { id: string }>()
  for (const source of facts.sources) {
    const id = source.asked.id.slice(0, 12)
    if (saved.size === mostCompared) break
    if (!saved.has(id) && open.some(({ target }) => couldFill(source, target)))
      saved.set(id, { id, ...words(source.asked) })
  }
  return {
    filled: fields.length - open.length,
    open: open.length,
    fields: open.map(({ entry, target }) => ({
      id: shortId(entry),
      ...words(target),
      options: target.options.slice(0, 40),
    })),
    saved: [...saved.values()],
  }
}
/**
 * Keeps which saved question asks the same as an open field. The rules and the field itself have
 * the last word, so what does not fit is left out. It can be repeated.
 */
export async function saveQuestionMatches(
  sheets: GoogleSheetsGateway,
  jobId: string,
  matches: { field: string; question: string }[],
  paths = jobApplierPaths(),
) {
  return lockedApplication(join(paths.local, 'submission-forms'), async () => {
    const facts = await known(sheets, await questions(sheets), jobId, paths)
    const fields = unanswered(jobId, facts)
    const changed = new Set<Question>()
    let filled = fields.filter(({ choice }) => choice).length
    for (const { q, entry, target, choice } of fields) {
      if (choice) continue
      const match = matches.find(({ field }) => field === shortId(entry))
      const source =
        match && facts.sources.find(({ asked }) => asked.id.slice(0, 12) === match.question)
      const revision =
        source &&
        chooseAnswer(target, facts.sources, facts.contact, source.asked.id)?.source?.revision
      if (!source || !revision) continue
      entry.match = {
        questionId: source.asked.id,
        answerId: revision.answerId,
        targetVersion: q.version,
      }
      changed.add(q)
      filled++
    }
    if (changed.size) await sheets.write([...changed].map(questionUpdate))
    return { filled, open: fields.length - filled }
  })
}

/** The jobs that a form was read for. */
export async function jobsWithForms(sheets: GoogleSheetsGateway) {
  return unique(
    (await questions(sheets)).flatMap(({ occurrences }) => occurrences.map((o) => o.jobId)),
  )
}

/**
 * Approves a yes in each field of a job that asks only for privacy or data storage terms, or takes
 * back the ones it gave once the person no longer agrees. What the person decided for a field
 * themselves stays. It can be repeated.
 */
export async function answerPrivacyFields(
  sheets: GoogleSheetsGateway,
  jobId: string,
  agreed: boolean,
  paths = jobApplierPaths(),
) {
  return lockedApplication(join(paths.local, 'submission-forms'), async () => {
    const all = await questions(sheets)
    const changed = new Set<Question>()
    for (const { q, entry } of formEntries(all, jobId)) {
      const own = ownAnswer(q, entry, all)
      const given = own?.origin === 'privacySetting'
      const answer = agreed ? privacyAnswer(targetOf(q, entry, jobId, {})) : null
      if (agreed ? entry.binding || (own && !(given && own.state === 'revoked')) : !given) continue
      if (answer === undefined || (!agreed && own?.state !== 'approved')) continue
      const previous = latest(q.history, q.id, 'job', jobId)
      const state = agreed ? 'approved' : 'revoked'
      q.history.push({
        ...newRevision(q, { scope: 'job', jobId, state, answer }, previous),
        origin: 'privacySetting',
        formId: entry.formId,
        previousAnswerId: previous?.answerId,
      })
      if (!q.reusable) q.answerStatus = state + ' (job)'
      changed.add(q)
    }
    if (changed.size) await sheets.write([...changed].map(questionUpdate))
    return { changed: changed.size }
  })
}

/** The next revision of an answer. */
function newRevision(
  q: Question,
  { scope, jobId, state, answer }: Pick<Revision, 'scope' | 'state' | 'answer'> & { jobId: string },
  previous: Revision | undefined,
): Revision {
  const revision = (previous?.revision ?? 0) + 1
  return {
    answerId: hash([q.id, scope, scope === 'job' ? jobId : '', revision, state, answer]),
    questionId: q.id,
    questionVersion: q.version,
    questionText: q.label,
    scope,
    sourceJobId: jobId,
    state,
    answer,
    changedAt: new Date().toISOString(),
    revision,
  }
}

export async function getSubmissionForm(
  sheets: GoogleSheetsGateway,
  jobId: string,
  formId: string,
  paths = jobApplierPaths(),
): Promise<z.infer<typeof FormDetail>> {
  const all = await questions(sheets)
  const entries = formEntries(all, jobId, formId)
  if (!entries.length)
    throw new NotFoundError('No matching submission form is recorded for this job.')
  const record = summary(formId, entries)
  const facts = await known(sheets, all, jobId, paths)
  const fields = entries.map(({ q, entry }) => ({
    fieldId: hash([formId, entry.position]),
    questionId: q.id,
    questionVersion: q.version,
    label: q.label,
    kind: q.kind,
    classification: q.level,
    required: entry.required,
    context: entry.observedContext ?? q.context,
    options: entry.observedOptions ?? q.options,
    observedLabel: entry.observedLabel ?? q.label,
    acceptsLetter: acceptsLetter(q, entry),
    privacy: asksPrivacyTerms(targetOf(q, entry, jobId, facts.jobs)),
    suggestion: suggestion(q, entry, facts),
  }))
  const file = archiveFile(formId, paths)
  const html = pathExists(file)
    ? readPrivate(file).toString('utf8')
    : inertHtml(
        fields.map((field, index) => ({
          ...field,
          label: entries[index].entry.observedLabel ?? field.label,
        })),
        record.formUrl,
      )
  return { ...record, fields, html }
}

export async function listAnswerHistory(
  sheets: GoogleSheetsGateway,
  jobId: string,
  formId: string,
  questionId: string,
) {
  const all = await questions(sheets)
  const occurrence = formEntries(all, jobId, formId).find(({ q }) => q.id === questionId)
  if (!occurrence) throw new NotFoundError('Question is absent from this form.')
  const linked = boundAnswer(occurrence.q, occurrence.entry, all)
  return [...occurrence.q.history, ...(linked ? [linked] : [])]
    .filter(
      (row) =>
        row.questionId === questionId && (row.scope === 'global' || row.sourceJobId === jobId),
    )
    .sort((a, b) => b.changedAt.localeCompare(a.changedAt))
}

export async function reviseSubmissionAnswer(
  sheets: GoogleSheetsGateway,
  data: z.infer<typeof AnswerInput>,
  paths = jobApplierPaths(),
): Promise<Revision> {
  return lockedApplication(join(paths.local, 'submission-forms'), async () => {
    const all = await questions(sheets)
    const occurrence = formEntries(all, data.jobId, data.formId).find(
      ({ q }) => q.id === data.questionId,
    )
    if (!occurrence) throw new NotFoundError('Question is absent from this form.')
    const { q, entry } = occurrence
    if (q.level === 'blocked' || q.level === 'sensitive')
      throw new Error('Handle this field in the employer form. Its answer is private.')
    if (data.resumeSource) {
      if (
        data.action !== 'save' ||
        data.scope !== 'job' ||
        !data.answer ||
        q.level === 'job-specific'
      )
        throw new BadRequestError('Only reusable résumé facts can supply a draft.')
      const source = data.resumeSource
      const snapshot = editorSnapshot(source.region, paths.root, data.jobId)
      if (
        digest(snapshot.raw) !== source.version ||
        source.fields.some((key) => !snapshot.fields[key]?.trim())
      )
        throw new ConflictError('Verify the résumé version and cited fields before saving.')
    }
    if (data.scope === 'global' && q.level === 'job-specific')
      throw new Error('This answer requires per-job review.')
    if (
      data.expectedQuestionVersion === undefined
        ? q.version !== initialQuestionVersion(q.id)
        : data.expectedQuestionVersion !== q.version
    ) {
      throw new ConflictError(
        'Question changed. Refresh its wording before saving or approving an answer.',
      )
    }
    const previous = latest(q.history, q.id, data.scope, data.jobId)
    const last =
      data.scope === 'job' && entry.binding
        ? boundAnswer(q, entry, all)
        : currentAnswer(q, data.scope, data.jobId)
    if (data.expectedAnswerId !== last?.answerId)
      throw new ConflictError('Answer changed. Refresh its history before editing.')
    const state =
      data.action === 'save' ? 'draft' : data.action === 'approve' ? 'approved' : 'revoked'
    const answer = state === 'revoked' ? null : (data.answer ?? last?.answer ?? null)
    if (state !== 'revoked' && answer === null) throw new Error('Provide an answer to save.')
    if (data.action === 'approve' && !last)
      throw new Error('Save an answer before approving or revoking it.')
    if (
      state === 'approved' &&
      data.answer !== undefined &&
      JSON.stringify(data.answer) !== JSON.stringify(last?.answer)
    ) {
      throw new BadRequestError('Save the new answer and review that revision before approving it.')
    }
    if (answer !== null) {
      const values = Array.isArray(answer) ? answer : [answer]
      if (q.options.length && values.some((value) => !q.options.includes(value)))
        throw new BadRequestError('Choose a listed form option.')
      if (values.some((value) => !safeAnswerValue(value, q.level))) {
        throw new BadRequestError(
          'Remove sensitive or identifying content before storing this answer.',
        )
      }
    }
    if (last?.state === state && JSON.stringify(last.answer) === JSON.stringify(answer)) return last

    if (data.scope === 'job') {
      const source =
        state !== 'revoked' && !data.resumeSource
          ? earlierAnswer(q, entry, await known(sheets, all, data.jobId, paths))?.source
          : undefined
      if (
        source?.revision.state === 'approved' &&
        !(
          source.asked.id === q.id &&
          source.revision.scope === 'job' &&
          source.revision.sourceJobId === data.jobId
        ) &&
        JSON.stringify(
          compatible({ ...q, options: entry.observedOptions ?? q.options }, source.revision.answer),
        ) === JSON.stringify(answer)
      ) {
        const { answerId } = source.revision
        const state = data.action === 'approve' ? 'approved' : 'draft'
        entry.match = { questionId: source.asked.id, answerId, targetVersion: q.version }
        entry.binding = { state, sourceId: answerId, changedAt: new Date().toISOString() }
        const linked = boundAnswer(q, entry, all)
        if (!linked) throw new ConflictError('The source answer changed.')
        await sheets.write([questionUpdate(q)])
        return linked
      }
      delete entry.binding
    }
    const { scope, jobId } = data
    const result: Revision = {
      ...newRevision(q, { scope, jobId, state, answer }, previous),
      resumeSource: data.action === 'approve' ? last?.resumeSource : data.resumeSource,
    }
    if (data.scope === 'global' && q.level === 'professional') {
      q.answerStatus = state
      q.reusable =
        state === 'approved' ? (Array.isArray(answer) ? answer.join(', ') : (answer ?? '')) : ''
    } else if (!q.reusable) {
      q.answerStatus = state + ' (' + data.scope + ')'
    }
    q.history.push({ ...result, formId: data.formId, previousAnswerId: previous?.answerId })
    await sheets.write([questionUpdate(q)])
    return result
  })
}

export async function listApprovedFormEvidence(sheets: GoogleSheetsGateway) {
  const all = await questions(sheets)
  return all
    .filter((q) => q.level === 'professional')
    .flatMap((q) => {
      const row = currentAnswer(q, 'global', '')
      return row?.state === 'approved' && usableAnswer(row.answer, q.level)
        ? [{ questionId: q.id, answerId: row.answerId, question: q.label, answer: row.answer }]
        : []
    })
}

export async function listSubmissionQuestionTable(
  sheets: GoogleSheetsGateway,
  jobId?: string,
  paths = jobApplierPaths(),
  jobs: Record<string, { title: string; company: string }> = loadCatalog(paths),
): Promise<z.infer<typeof QuestionTableRow>[]> {
  const all = await questions(sheets)
  return all
    .flatMap((q) =>
      q.occurrences
        .filter((entry) => !jobId || entry.jobId === jobId)
        .map((entry) => {
          const job = jobs[entry.jobId]
          const latestAnswer = entry.binding
            ? boundAnswer(q, entry, all)
            : (currentAnswer(q, 'job', entry.jobId) ?? currentAnswer(q, 'global', entry.jobId))
          const answer =
            latestAnswer &&
            !['blocked', 'sensitive'].includes(q.level) &&
            (latestAnswer.answer === null || usableAnswer(latestAnswer.answer, q.level))
              ? latestAnswer
              : undefined
          return {
            questionId: q.id,
            questionVersion: q.version,
            question: q.label,
            observedQuestion: entry.observedLabel ?? q.label,
            jobId: entry.jobId,
            title: job?.title ?? '',
            company: job?.company ?? '',
            formId: entry.formId,
            fieldId: hash([entry.formId, entry.position]),
            formUrl: q.urls[q.forms.indexOf(entry.formId)] ?? '',
            kind: q.kind,
            classification: q.level,
            context: entry.observedContext ?? q.context,
            required: entry.required,
            options: entry.observedOptions ?? q.options,
            answer,
          }
        }),
    )
    .sort(
      (a, b) =>
        a.title.localeCompare(b.title) ||
        a.company.localeCompare(b.company) ||
        a.jobId.localeCompare(b.jobId) ||
        a.question.localeCompare(b.question),
    )
}

export async function editSubmissionQuestion(
  sheets: GoogleSheetsGateway,
  data: z.infer<typeof QuestionEditInput>,
  paths = jobApplierPaths(),
) {
  return lockedApplication(join(paths.local, 'submission-forms'), async () => {
    const all = await questions(sheets)
    const q = all.find((row) => row.id === data.questionId)
    if (!q) throw new NotFoundError('Question is absent from the application catalog.')
    if (q.version !== data.expectedQuestionVersion)
      throw new ConflictError('Question changed. Refresh its wording before editing.')
    const label = redacted(data.text)
    if (!label || label !== clear(data.text))
      throw new BadRequestError('Remove identifying data and enter the question wording.')
    if (q.label === label)
      return {
        questionId: q.id,
        questionVersion: q.version,
        question: q.label,
        invalidatedAnswers: 0,
      }
    const signature = questionSignature(label, q.kind, q.context, q.options)
    if (
      all.some(
        (row) =>
          row.id !== q.id &&
          (row.id === signature ||
            [row.label, ...row.occurrences.map((entry) => entry.observedLabel ?? row.label)].some(
              (observed) =>
                questionSignature(observed, row.kind, row.context, row.options) === signature,
            )),
      )
    ) {
      throw new ConflictError('The edited wording would duplicate another catalog question.')
    }
    const level = classification(label, q.context, q.kind)
    if (
      ['blocked', 'sensitive'].includes(level) &&
      level !== q.level &&
      q.history.some((item) => item.answer !== null)
    ) {
      throw new BadRequestError(
        'A question with answer history cannot be changed into a sensitive field.',
      )
    }
    const applicable = new Set(
      q.history
        .filter((item) => item.scope === 'job' && item.sourceJobId)
        .map((item) => item.sourceJobId!),
    )
    const invalidatedAnswers = [
      currentAnswer(q, 'global', ''),
      ...[...applicable].map((job) => currentAnswer(q, 'job', job)),
    ].filter((item) => item?.state === 'approved').length
    const oldLabel = q.label
    const oldVersion = q.version
    q.occurrences = q.occurrences.map((entry) => ({
      ...entry,
      observedLabel: entry.observedLabel ?? oldLabel,
    }))
    q.history = q.history.map((item) => ({
      ...item,
      questionVersion: item.questionVersion ?? oldVersion,
      questionText: item.questionText ?? oldLabel,
    }))
    q.label = label
    q.version = hash([oldVersion, label])
    q.level = level
    q.answerStatus = invalidatedAnswers ? 'needs-review' : ''
    q.reusable = ''
    await sheets.write([questionUpdate(q)])
    return { questionId: q.id, questionVersion: q.version, question: q.label, invalidatedAnswers }
  })
}

// Resolve only IDs chosen by a stored submission, never the latest value of a shared question.
export async function historicalAnswers(store: GoogleSheetsGateway) {
  const all = await questions(store)
  return new Map(all.flatMap((q) => q.history.map((r) => [r.answerId, r.answer] as const)))
}
