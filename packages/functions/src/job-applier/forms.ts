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
} from '../functions/forms/forms.schemas.js'
import type { GoogleSheetsGateway, SheetUpdate } from './google-sheets.js'
import {
  digest,
  jobApplierPaths,
  loadJob,
  lockedApplication,
  pathExists,
  readPrivate,
  writePrivate,
} from './storage.js'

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
}
type Question = {
  row: number
  id: string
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

function classification(label: string, context: string, kind: Kind): Level {
  if (kind === 'file' || secrets.test(label)) return 'blocked'
  if (sensitive.test(label + ' ' + context)) return 'sensitive'
  if (
    /\b(?:salary|pay|sponsor|work authori[sz]|visa|notice period|start date|relocat|this role|this company|this position|why us|how did you hear|office location|preferred location)\w*/i.test(
      label,
    )
  )
    return 'job-specific'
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

function formUrl(url: string): string {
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
    return id
      ? [
          {
            row: index + 2,
            id,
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
            occurrences: jsonArray(occurrences),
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
  const reusable = latest(q.history, q.id, 'global', '')
  q.reusable =
    q.level === 'professional' &&
    reusable?.state === 'approved' &&
    usableAnswer(reusable.answer, q.level)
      ? Array.isArray(reusable.answer)
        ? reusable.answer.join(', ')
        : reusable.answer
      : ''
  const revisions = JSON.stringify(q.history)
  const occurrences = JSON.stringify(q.occurrences)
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
    const id = hash([
      normalize(label),
      field.kind,
      normalize(context),
      options.map(normalize).sort(),
    ])
    const level = classification(label, context, field.kind)
    return { label, context, options, kind: field.kind, required: field.required, id, level }
  })
  const formId = hash([url, fields.map((field) => [field.id, field.required])])
  const file = archiveRelative(formId)
  return lockedApplication(join(paths.local, 'submission-forms'), async () => {
    const all = await questions(sheets)
    const byId = new Map(all.map((q) => [q.id, q]))
    let nextRow = all.reduce((last, q) => Math.max(last, q.row + 1), 2)
    const now = new Date().toISOString()
    const changed = new Set<Question>()
    const capturedBefore = all.some((q) =>
      q.occurrences.some((item) => item.formId === formId && item.jobId === data.jobId),
    )
    fields.forEach((field, position) => {
      let q = byId.get(field.id)
      if (!q) {
        q = {
          ...field,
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

function suggestion(q: Question, values: Revision[], jobId: string) {
  if (['blocked', 'sensitive'].includes(q.level)) return undefined
  const local = latest(values, q.id, 'job', jobId)
  const match = local ?? latest(values, q.id, 'global', jobId)
  if (match?.state !== 'approved' || !usableAnswer(match.answer, q.level)) return undefined
  return {
    answerId: match.answerId,
    answer: match.answer,
    scope: match.scope,
    requiresReview: q.level !== 'professional' || match.scope !== 'global',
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
  const fields = entries.map(({ q, entry }) => ({
    fieldId: hash([formId, entry.position]),
    questionId: q.id,
    label: q.label,
    kind: q.kind,
    classification: q.level,
    required: entry.required,
    context: q.context,
    options: q.options,
    suggestion: suggestion(q, q.history, jobId),
  }))
  const file = archiveFile(formId, paths)
  const html = pathExists(file)
    ? readPrivate(file).toString('utf8')
    : inertHtml(fields, record.formUrl)
  return { ...record, fields, html }
}

export async function listAnswerHistory(
  sheets: GoogleSheetsGateway,
  jobId: string,
  formId: string,
  questionId: string,
) {
  const all = await questions(sheets)
  const target = formEntries(all, jobId, formId).find(({ q }) => q.id === questionId)?.q
  if (!target) throw new NotFoundError('Question is absent from this form.')
  return target.history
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
    const q = formEntries(all, data.jobId, data.formId).find(({ q }) => q.id === data.questionId)?.q
    if (!q) throw new NotFoundError('Question is absent from this form.')
    if (q.level === 'blocked' || q.level === 'sensitive')
      throw new Error('Handle this field in the employer form. Its answer is private.')
    if (data.scope === 'global' && q.level === 'job-specific')
      throw new Error('This answer requires per-job review.')
    const last = latest(q.history, q.id, data.scope, data.jobId)
    if (data.expectedAnswerId !== last?.answerId)
      throw new ConflictError('Answer changed. Refresh its history before editing.')
    const state =
      data.action === 'save' ? 'draft' : data.action === 'approve' ? 'approved' : 'revoked'
    const answer = state === 'revoked' ? null : (data.answer ?? last?.answer ?? null)
    if (state !== 'revoked' && answer === null) throw new Error('Provide an answer to save.')
    if (data.action !== 'save' && !last)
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
        throw new Error('Choose a listed form option.')
      if (values.some((value) => !safeAnswerValue(value, q.level))) {
        throw new Error('Remove sensitive or identifying content before storing this answer.')
      }
    }
    if (last?.state === state && JSON.stringify(last.answer) === JSON.stringify(answer)) return last

    const revision = (last?.revision ?? 0) + 1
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
    q.history.push({ ...result, formId: data.formId, previousAnswerId: last?.answerId })
    await sheets.write([questionUpdate(q)])
    return result
  })
}

export async function listApprovedFormEvidence(sheets: GoogleSheetsGateway) {
  const all = await questions(sheets)
  return all
    .filter((q) => q.level === 'professional')
    .flatMap((q) => {
      const row = latest(q.history, q.id, 'global', '')
      return row?.state === 'approved' && usableAnswer(row.answer, q.level)
        ? [{ questionId: q.id, answerId: row.answerId, question: q.label, answer: row.answer }]
        : []
    })
}
