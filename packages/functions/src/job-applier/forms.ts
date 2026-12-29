import { editorSnapshot } from './drafts.js'
import { BadRequestError, ConflictError, NotFoundError, PayloadTooLargeError } from '#pikku/error'
import { join } from 'node:path'
import type { z } from 'zod'
import type {
  AnswerInput,
  AnswerRevision,
  CaptureInput,
  Classification,
  FormDetail,
  FormField,
  FormKind,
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
type Kind = z.infer<typeof FormKind>
type Level = z.infer<typeof Classification>
type Capture = z.infer<typeof CaptureInput>
type Revision = z.infer<typeof AnswerRevision>
type Occurrence = {
  jobId: string
  formId: string
  position: number
  required: boolean
  capturedAt: string
  observedLabel?: string
  observedOptions?: string[]
  observedContext?: string
  binding?: { state: 'draft' | 'approved'; changedAt: string; sourceId: string }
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
const clear = (text: string): string => text.replace(/\s+/g, ' ').trim()
const normalize = (text: string): string =>
  clear(text.normalize('NFKC'))
    .replace(/[\s*：:]+$/, '')
    .toLowerCase()
const unique = <T>(values: T[]): T[] => [...new Set(values)]
const secrets =
  /\b(?:password|passphrase|pin code|captcha|session token|access token|api key|recovery code|social security|ssn|passport number|driver'?s? licen[cs]e number|bank account|credit card|security code|one.time code)\b/i
const sensitive =
  /\b(?:disability|gender|sex(?:ual orientation)?|pronouns|ethnicity|race|racial|veteran|birth date|date of birth|medical history|health status|diagnosis|religion|criminal record)\b/i
const privateUrlSegment = /[\w.+-]+@[\w.-]+\.[a-z]{2,}|\b[A-Za-z0-9_.-]{64,}\b/i
const personalValue =
  /[\w.+-]+@[\w.-]+\.[a-z]{2,}|(?:\+\d{1,3}[- .]?)?(?:\d[- .()]?){9,15}|\b[A-Za-z0-9_.-]{64,}\b/i

function redacted(text: string): string {
  return clear(text.replace(new RegExp(personalValue.source, 'gi'), '[redacted]'))
}

function contactKey(label: string) {
  const cleanLabel = normalize(label)
    .replace(/[?.:*]+$/, '')
    .trim()
    .replace(/^(?:(?:what is|what’s|what's|please (?:provide|enter|select)) )?(?:your )?/, '')
  if (
    /^(?:home country|country of (?:current )?residence|current country|country (?:you (?:currently )?live in|of residency)|country where you live)$/.test(
      cleanLabel,
    )
  )
    return 'residence'
  if (/^(?:location|current location|city and country)$/.test(cleanLabel)) return 'location'
  if (/^(?:e-?mail(?: address)?)$/.test(cleanLabel)) return 'email'
  if (/^(?:phone|mobile|telephone)(?: number)?$/.test(cleanLabel)) return 'phone'
  if (/^linkedin(?: profile)?(?: url| link)?$/.test(cleanLabel)) return 'linkedin'
  if (
    /^(?:first name|last name|full name|home address|city|country|postcode|zip code)$/.test(
      cleanLabel,
    )
  )
    return cleanLabel
  return ''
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
      matchedQuestionId: field.matchedQuestionId,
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
    const sources = answerSources(all)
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
        const match = matchSource(sources, q, field.matchedQuestionId)
        q.occurrences.push({
          match,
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

function safeAnswerValue(value: unknown, level: Level): boolean {
  return (
    typeof value === 'string' &&
    Boolean(value.trim()) &&
    !secrets.test(value) &&
    !sensitive.test(value) &&
    (level === 'contact' || !personalValue.test(value))
  )
}

function usableAnswer(answer: unknown, level: Level): answer is NonNullable<Revision['answer']> {
  const values = Array.isArray(answer) ? answer : [answer]
  return values.length > 0 && values.every((value) => safeAnswerValue(value, level))
}

// A capture maps a field to an approved or résumé-sourced revision. Only metadata leaves the database
// for matching. A revoked, edited or conflicting source never supplies a value.
function answerSources(all: Question[]) {
  return all.flatMap((q) => {
    if (q.level !== 'professional' && q.level !== 'contact') return []
    const answers = [currentAnswer(q, 'global', '')]
    for (const id of q.jobs) {
      const row = currentAnswer(q, 'job', id)
      if (q.level === 'contact' || row?.resumeSource) answers.push(row)
    }
    const approved = answers.filter(
      (a): a is Revision =>
        !!a &&
        (a.state === 'approved' || (a.state === 'draft' && !!a.resumeSource)) &&
        usableAnswer(a.answer, q.level),
    )
    if (new Set(approved.map((a) => JSON.stringify(a.answer))).size !== 1) return []
    return [{ q, revision: approved[0] }]
  })
}
type Sources = ReturnType<typeof answerSources>
export async function matchingQuestions(store: GoogleSheetsGateway) {
  return answerSources(await questions(store)).map(({ q }) => ({
    id: q.id,
    label: q.label,
    context: q.context,
    kind: q.kind,
  }))
}
function compatible(q: Question, revision: Revision) {
  const answer = revision.answer
  if (!usableAnswer(answer, q.level)) return
  const many = q.kind === 'multiselect' || q.kind === 'checkbox'
  if (many !== Array.isArray(answer)) return
  if (q.kind === 'number' && !Number.isFinite(Number(answer))) return
  const values = Array.isArray(answer) ? answer : [answer]
  if (!q.options.length) return answer
  const matched = values.map((value) =>
    q.options.find((opt) => normalize(opt) === normalize(value)),
  )
  if (!matched.every((v): v is string => !!v)) return
  return many ? matched : matched[0]
}
function matchSource(sources: Sources, target: Question, proposed?: string) {
  if (
    !['contact', 'professional'].includes(target.level) ||
    /\b(?:citizenship|nationality|birth|consent|attest|certify|sponsor|visa|work authori|relocat|agree to|terms of|privacy policy)\w*/i.test(
      target.label + ' ' + target.context,
    )
  )
    return
  const key = contactKey(target.label)
  const matches = sources.filter(({ q }) => {
    if (target.level !== q.level) return false
    if (key) return key === contactKey(q.label)
    return q.id === proposed || q.id === target.id
  })
  if (!matches.length || new Set(matches.map((m) => JSON.stringify(m.revision.answer))).size !== 1)
    return
  const { q, revision } = matches[0]
  if (!compatible(target, revision)) return
  return { questionId: q.id, answerId: revision.answerId, targetVersion: target.version }
}
// One immutable approved source. Each occurrence records only its own acceptance.
function boundAnswer(q: Question, entry: Occurrence, sources: Sources): Revision | undefined {
  const binding = entry.binding
  const link = entry.match
  if (!binding || !link || link.targetVersion !== q.version || binding.sourceId !== link.answerId)
    return
  const source = sources.find(
    (s) => s.q.id === link.questionId && s.revision.answerId === link.answerId,
  )
  if (!source || source.revision.state !== 'approved') return
  const answer = compatible({ ...q, options: entry.observedOptions ?? q.options }, source.revision)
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
    revision: source.revision.revision,
    answer,
  }
}
function suggestion(q: Question, entry: Occurrence, sources: Sources) {
  if (['blocked', 'sensitive'].includes(q.level)) return undefined
  const local = entry.binding
    ? boundAnswer(q, entry, sources)
    : currentAnswer(q, 'job', entry.jobId)
  if (entry.binding && !local) return
  const mapping = entry.match ?? matchSource(sources, q)
  const source =
    mapping?.targetVersion === q.version
      ? sources.find(
          (s) => s.q.id === mapping.questionId && s.revision.answerId === mapping.answerId,
        )
      : undefined
  const match = local ?? currentAnswer(q, 'global', entry.jobId) ?? source?.revision
  if (
    !match ||
    (match.state !== 'approved' &&
      !(match.state === 'draft' && match.resumeSource && match === source?.revision))
  )
    return
  const answer = compatible({ ...q, options: entry.observedOptions ?? q.options }, match)
  if (!answer) return
  const linked = match === source?.revision
  return {
    sourceLabel: linked ? source!.q.label : q.label,
    answerId: match.answerId,
    answer,
    scope: match.scope,
    requiresReview: linked || q.level !== 'professional' || match.scope !== 'global',
    sourceJobId: match.sourceJobId,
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
  const sources = answerSources(all)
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
    acceptsLetter: isCoverLetterField({
      kind: q.kind,
      observedQuestion: entry.observedLabel ?? q.label,
      context: q.context,
    }),
    suggestion: suggestion(q, entry, sources),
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
  const linked = boundAnswer(occurrence.q, occurrence.entry, answerSources(all))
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
    const sources = answerSources(all)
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
        ? boundAnswer(q, entry, sources)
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
      const mapping = entry.match ?? matchSource(sources, q)
      const source = sources.find(
        (s) => s.q.id === mapping?.questionId && s.revision.answerId === mapping.answerId,
      )
      if (
        state !== 'revoked' &&
        !data.resumeSource &&
        mapping?.targetVersion === q.version &&
        source?.revision.state === 'approved' &&
        !(
          source.q.id === q.id &&
          source.revision.scope === 'job' &&
          source.revision.sourceJobId === data.jobId
        ) &&
        JSON.stringify(
          compatible({ ...q, options: entry.observedOptions ?? q.options }, source.revision),
        ) === JSON.stringify(answer)
      ) {
        entry.match = mapping
        entry.binding = { state, sourceId: mapping.answerId, changedAt: new Date().toISOString() }
        const linked = boundAnswer(q, entry, sources)
        if (!linked) throw new ConflictError('The source answer changed.')
        await sheets.write([questionUpdate(q)])
        return linked
      }
      delete entry.binding
    }
    const revision = (previous?.revision ?? 0) + 1
    const answerId = hash([
      q.id,
      data.scope,
      data.scope === 'job' ? data.jobId : '',
      revision,
      state,
      answer,
    ])
    const changedAt = new Date().toISOString()
    const result: Revision = {
      answerId,
      questionId: q.id,
      questionVersion: q.version,
      questionText: q.label,
      resumeSource: data.action === 'approve' ? last?.resumeSource : data.resumeSource,
      scope: data.scope,
      sourceJobId: data.jobId,
      state,
      answer,
      changedAt,
      revision,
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
  const sources = answerSources(all)
  return all
    .flatMap((q) =>
      q.occurrences
        .filter((entry) => !jobId || entry.jobId === jobId)
        .map((entry) => {
          const job = jobs[entry.jobId]
          const latestAnswer = entry.binding
            ? boundAnswer(q, entry, sources)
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
