import { installedAssistants } from '../providers/detect.js'
import { postedForOf } from '../employers/posted-for.js'
import { automationRefusal } from '../providers/settings.js'
import { previewMode } from '../lib/preview.js'
import { ensureResumeReady, jobRegion, soleRegion } from './drafts.js'
import { preliminaryScore } from './preliminary.js'
import { readJobSearch } from './onboarding.js'
import { unqueueScores } from './job-scores.js'
import { readStandings } from './search-priorities.js'
import { readTracks } from '../scoring/tracks.js'
import { choiceViews, recordChoice } from '../scoring/choices.js'
import { addedByPerson, jobIdFor, readScoringProfile } from './scout.js'
import { applicationWrite, submitted as isSubmitted, snapshotSubmission } from './submission.js'
import { letterPdfStatus } from './letters.js'
import { confirmRun, enqueue, stopRun } from './codex-queue.js'
import { resumeEvidence, saveResumeEvidence } from './resume-evidence.js'
import {
  companyIdFor,
  indexRecords,
  lookupOf,
  queueCompany,
  type ImportedJob,
} from './companies.js'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import type { Kysely } from 'kysely'
import type { DB } from '#job-db/schema.gen.js'
import type { z } from 'zod'
import { ConflictError } from '#pikku/error'
import type { SingletonServices } from '#pikku/function'
import { documentStates } from './applications.js'
import { planFields, withheldDocument } from './fill-fields.js'
import { asksPrivacyTerms } from './privacy-terms.js'
import {
  getSubmissionForm,
  formUrl,
  isCoverLetterField,
  listSubmissionQuestionTable,
} from './forms.js'
import type { GoogleSheetsGateway } from './google-sheets.js'
import {
  jobApplierPaths,
  loadCatalog,
  digest,
  readJson,
  applicationFolder,
  type JobRecord,
} from './storage.js'
import type { PostingReview } from './scout.schemas.js'
import { trackerHeaders } from './sheets-plan.js'
import {
  JobState,
  type TrackerChange,
  type TrackerArchiveInput,
  type TrackerRow,
  type BrowserWorkInput,
} from './tracker.schemas.js'
import { markSubmitted, undecided } from './application-status.js'
import { applyMail } from '../mail/mail-store.js'
import { recordOutcomes } from '../learning/outcomes.js'

type RecordState = z.infer<typeof JobState>
type Row = z.infer<typeof TrackerRow>
type DBConnection = Kysely<DB>
type Questions = Awaited<ReturnType<typeof listSubmissionQuestionTable>>
type Grid = { name: string; display: string[][]; values: (string | number | boolean | null)[][] }
type ArchiveJob = JobRecord & {
  first?: string
  last?: string
  source?: string
  score?: number | null
  review?: Partial<PostingReview>
}
export function coverStatus(
  fields: (Pick<Questions[number], 'observedQuestion' | 'kind'> & { context?: string })[],
): Row['cover'] {
  return fields.some(isCoverLetterField) ? 'allowed' : fields.length ? 'unavailable' : 'unknown'
}
export async function permitsLetter(store: GoogleSheetsGateway, id: string) {
  const fields = await listSubmissionQuestionTable(store, id)
  return coverFor(fields, loadCatalog()[id]) === 'allowed'
}
/** Whether the application is not whole without a letter: the person asked for one, or its form does. */
export async function needsLetter(store: GoogleSheetsGateway, id: string) {
  const fields = await listSubmissionQuestionTable(store, id)
  const job = loadCatalog()[id]
  return (
    coverFor(fields, job) === 'allowed' &&
    (!!job?.coverLetter || fields.some((field) => field.required && isCoverLetterField(field)))
  )
}
/** Until a form is read, the person's own request for a letter counts. Then the form decides. */
function coverFor(fields: Parameters<typeof coverStatus>[0], job?: JobRecord) {
  const cover = coverStatus(fields)
  return cover === 'unknown' && job?.coverLetter ? 'allowed' : cover
}
export function completion(completed: RecordState['completed'], cover: Row['cover']) {
  const required = ['resume', 'form', 'outreach']
  if (cover === 'allowed') required.push('letter')
  return {
    total: required.length,
    done: required.filter((step) => completed.some((value) => value === step)).length,
  }
}
function validLink(value: unknown) {
  try {
    const u = new URL(String(value))
    return u.protocol === 'https:' && !u.username && !u.password ? u.href : ''
  } catch {
    return ''
  }
}
/** The employer's own page for applying, or '' while none was saved. */
export function applicationAddress(
  id: string,
  fields: { formUrl: string }[],
  paths = jobApplierPaths(),
) {
  const file = join(applicationFolder(id, paths), 'target.json')
  const target = readJson<{ application?: string }>(file, {})
  return validLink(target.application) || validLink(fields[0]?.formUrl)
}
function localCells(id: string, job: ArchiveJob) {
  const r = job.review
  return [
    job.title,
    job.company,
    job.score,
    'New',
    r?.direct,
    r?.fit,
    r?.tags?.join(', '),
    r?.location ?? r?.market ?? job.location,
    r?.mode,
    'LinkedIn',
    r?.reason,
    r?.check,
    r?.pay,
    job.first,
    job.last,
    r?.age,
    job.versions.at(-1)?.path,
    id,
    '',
    '',
    '',
    '',
    r?.mutual,
    '',
    '',
  ].map((c) => String(c ?? ''))
}
// Only the durable import step consumes scouting files and workbook values.
export async function importJobs(db: DBConnection, paths = jobApplierPaths()) {
  const sheets = await db
    .selectFrom('jobApplierWorkbook')
    .selectAll()
    .where('name', 'in', ['Networking', 'Opportunities'])
    .execute()
  const grids = sheets.map((s) => JSON.parse(s.gridJson) as Grid)
  const data = (name: string) => grids.find((s) => s.name === name)
  const grid = data('Opportunities')
  const sources = new Map<string, string[]>()
  for (const row of grid?.display.slice(1) ?? [])
    if (/^\d+$/.test(row[17])) sources.set(row[17], row)
  const catalog: Record<string, ArchiveJob> = loadCatalog(paths)
  const jobs: ImportedJob[] = []
  const sole = soleRegion(paths.root)
  for (const id of new Set([...sources.keys(), ...Object.keys(catalog)])) {
    const job = catalog[id]
    const original = sources.get(id)
    const local = job && localCells(id, job)
    const cells = original ? [...original] : local
    // Refresh scouting facts while keeping dates, notes and other user-managed cells.
    if (original && local && job.review) {
      for (const i of [0, 1, 2, 4, 5, 6, 7, 8, 10, 11, 12, 14, 15, 16, 22]) {
        if (local[i] !== '') cells[i] = local[i]
      }
    }
    const url =
      validLink(job?.url) || (job?.told ? '' : 'https://www.linkedin.com/jobs/view/' + id + '/')
    const domain = url ? new URL(url).hostname.replace(/^www\./, '') : addedByPerson
    const source =
      job?.source?.trim() || (/(^|\.)linkedin\.com$/i.test(domain) ? 'LinkedIn' : domain)
    cells[9] = source
    const contact = data('Networking')?.display.find((row) => row[10] === id)
    const state: RecordState = {
      completed: [],
      selected: /^true$/i.test(cells[24] ?? ''),
      status: cells[3] || 'New',
      applied: cells[18] ?? '',
      notes: cells[19] ?? '',
      lead: contact?.[1] || job?.review?.contact || '',
      profile: validLink(contact?.[7]),
      message: '',
      requests: [],
      lastAction: '',
    }
    const score = Number(cells[2])
    jobs.push({
      ...state,
      id,
      cells,
      url,
      source,
      captureHash: digest(JSON.stringify(job ?? original)),
      outOfScope: job?.review?.track === false,
      title: cells[0],
      company: cells[1],
      companyId: companyIdFor(cells[1]),
      ageAtCapture: cells[15] || null,
      compensation: cells[12] || null,
      location: cells[7] ?? '',
      score: cells[2] && Number.isFinite(score) ? score : null,
      region: job ? jobRegion(id, job, paths, sole) : '',
      downloaded: Boolean(job?.versions.length),
    })
  }
  return indexRecords(db, jobs, paths)
}

export async function readTracker(
  db: DBConnection,
  store: GoogleSheetsGateway,
  paths = jobApplierPaths(),
) {
  const [sheets, records, threads, standings, tracks, readings, checks] = await Promise.all([
    db.selectFrom('jobApplierWorkbook').selectAll().execute(),
    db
      .selectFrom('jobApplierJobs as j')
      .innerJoin('jobApplierCompanies as c', 'j.companyId', 'c.companyId')
      .innerJoin('jobApplierApplications as a', 'a.jobId', 'j.jobId')
      .selectAll('j')
      .select(['c.name as company', 'c.researchedAt', 'c.researchKey', 'c.researchDue'])
      .select(['a.version', 'a.dataJson'])
      .execute(),
    db
      .selectFrom('jobApplierCodexRuns')
      .select(['jobId', 'threadId', 'kind', 'state', 'reason'])
      .where((eb) => eb.or([eb('threadId', 'is not', null), eb('kind', '=', 'download')]))
      .orderBy('updatedAt', 'asc')
      .execute(),
    readStandings(db),
    readTracks(db),
    choiceViews(db),
    db
      .selectFrom('jobApplierListingChecks')
      .select(['jobId', 'evidence', 'checkedMs'])
      .where('result', 'in', ['closed', 'gone'])
      .execute(),
  ])
  const gone = new Map(
    checks.map(({ jobId, evidence, checkedMs }) => [jobId, { evidence, checkedAt: checkedMs }]),
  )
  const grids = sheets.map((s) => JSON.parse(s.gridJson) as Grid)
  const questions = await listSubmissionQuestionTable(
    store,
    undefined,
    paths,
    Object.fromEntries(records.map((j) => [j.jobId, j])),
  )
  const latestThread = new Map<string, string>()
  const downloads = new Map<string, Row['downloadState']>()
  for (const thread of threads) {
    if (thread.threadId && !latestThread.has(thread.jobId))
      latestThread.set(thread.jobId, thread.threadId)
    if (thread.kind === 'download' && ![thread.state, thread.reason].includes('cancelled')) {
      const s = String(thread.state)
      downloads.set(
        thread.jobId,
        s === 'queued' || s === 'running' || s === 'blocked' ? s : undefined,
      )
    }
  }
  const catalog = loadCatalog(paths)
  const search = await readJobSearch(db)
  // An estimate needs the role types. Without them a posting waits for its review.
  const profile = search && readScoringProfile(paths, search)
  const jobs: Row[] = records.map((record) => {
    const {
      jobId: id,
      company,
      companyId,
      title,
      score: reviewedScore,
      location,
      listingUrl: url,
      source,
      ageAtCapture,
      compensation,
      version,
    } = record
    const state = JobState.parse(JSON.parse(record.dataJson))
    const details: Record<string, string> = JSON.parse(record.detailsJson)
    // By the person's own weights once they gave some, so the list sorts by what matters to them.
    const { triage: weighted, standing } = standings.get(id)!
    const known = weighted?.total ?? reviewedScore
    const score =
      known ?? (profile && preliminaryScore({ title, company, location, details }, profile, search))
    const cells = [
      title,
      company,
      score,
      state.status,
      details.direct,
      details.fit,
      details.industry,
      location,
      details.workplace,
      source,
      details.match,
      details.check,
      compensation,
      details.entered,
      details.seen,
      ageAtCapture,
      record.archivePath,
      id,
      state.applied,
      state.notes,
      details.lastResponse,
      details.response,
      details.mutuals,
      details.locationFit,
      state.selected,
    ].map((c) => String(c ?? ''))
    const fields = questions.filter((q) => q.jobId === id)
    for (const receipt of isSubmitted(state) ? [] : (state.verifiedPages ?? [])) {
      const confirmed = receipt.fields.filter(({ fieldId, answerId }) =>
        fields.some(
          (f) =>
            f.formId === receipt.formId &&
            f.fieldId === fieldId &&
            (!answerId || (f.answer?.answerId === answerId && f.answer.state === 'approved')),
        ),
      )
      if (
        confirmed.length !== receipt.fields.length &&
        /ready (?:to submit|for Next)/i.test(state.lastAction)
      )
        state.lastAction = ''
      receipt.fields = confirmed
    }
    const cover = coverFor(fields, catalog[id])
    return {
      ...state,
      threadId: latestThread.get(id) ?? undefined,
      id,
      company,
      companyId,
      companyInfo: lookupOf(record),
      postedFor: postedForOf(record) ?? undefined,
      title,
      score,
      preliminary: known === null && score !== null,
      triage: weighted,
      standing,
      learned: readings.get(id),
      gone: gone.get(id),
      location,
      url,
      source,
      ageAtCapture,
      compensation,
      version,
      cells,
      region: record.region === 'US' ? 'US' : record.region === 'EU' ? 'EU' : '',
      downloaded: !!record.archived,
      downloadState: record.archived ? undefined : downloads.get(id),
      application: applicationAddress(id, fields, paths),
      cover,
      letterPdf:
        !isSubmitted(state) && cover === 'allowed' && state.completed.includes('letter')
          ? letterPdfStatus(id, paths)
          : undefined,
      pages: new Set(fields.map((f) => f.formId)).size,
      ...completion(state.completed, cover),
    }
  })
  return {
    jobs,
    tracks: tracks.map(({ trackId, name }) => ({ trackId, name })),
    headers: [...trackerHeaders],
    importedAt: sheets[0]?.importedAt ?? '',
    tabs: grids.map((g) => ({
      name: g.name,
      rows: g.values.slice(1).filter((row) => row.some(Boolean)).length,
    })),
  }
}
const sameIds = (one: string[], two: string[]) =>
  one.every((id) => two.includes(id)) && two.every((id) => one.includes(id))
/** What the person's setting for privacy terms answered on this page. It needs no choice of its own. */
const answeredBySetting = (fields: Questions, formId: string) =>
  fields.flatMap(({ formId: page, answer }) =>
    page === formId && answer?.origin === 'privacySetting' && answer.state === 'approved'
      ? [answer.answerId]
      : [],
  )
const declaration = /\b(consent|privacy policy|acknowledge|certify|agree to|terms of)\b/i
/** The chosen answers of a page. Two fields can share one answer, so its ID counts once. */
export function verifiedAnswers(fields: Questions, formId: string, ids: string[]) {
  const selected = fields.filter(
    (f) => f.formId === formId && f.answer && ids.includes(f.answer.answerId),
  )
  if (
    !ids.length ||
    !sameIds(
      selected.map((f) => f.answer!.answerId),
      ids,
    )
  )
    throw new ConflictError('The selected answers have changed. Recheck the form.')
  return selected.map((f) => {
    const a = f.answer
    if (
      !a?.answer ||
      a.state !== 'approved' ||
      a.scope !== 'job' ||
      a.sourceJobId !== f.jobId ||
      f.kind === 'file' ||
      ['blocked', 'sensitive'].includes(f.classification) ||
      // A yes to privacy terms may be entered. Any other declaration is the person's to make.
      (declaration.test(f.observedQuestion) &&
        !asksPrivacyTerms({ ...f, label: f.observedQuestion }))
    )
      throw new ConflictError('Only reviewed job answers may be filled automatically.')
    return {
      fieldId: f.fieldId,
      answerId: a.answerId,
      label: f.observedQuestion,
      context: f.context,
      kind: f.kind,
      options: f.options,
      answer: a.answer,
      /** Who said yes and when, for a field that asks for consent. */
      origin: a.origin,
      approvedAt: a.changedAt,
    }
  })
}
// Visibility belongs to the tracker, independent of the saved HTML and discovery index.
// One transaction prevents partial bulk actions when another tab edits a selected job.
export async function archiveTrackerJobs(
  db: DBConnection,
  input: z.infer<typeof TrackerArchiveInput>,
) {
  const { jobs, reason } = input
  return db.transaction().execute(async (tx) => {
    const standings = await readStandings(tx)
    const changed = await setArchived(
      tx,
      jobs,
      reason !== null,
      reason ? { reason, by: 'person', atMs: Date.now() } : undefined,
    )
    for (const jobId of changed)
      await recordChoice(tx, jobId, reason ?? 'restore', standings.get(jobId)!)
    // What the app saw may have been wrong, so a job that comes back is looked at again.
    if (!reason && changed.length)
      await tx.deleteFrom('jobApplierListingChecks').where('jobId', 'in', changed).execute()
    return { changed: changed.length }
  })
}
/**
 * Archives a job whose posting is gone, unless the person has acted on it. Whether it did. `may`
 * decides instead for a job that they did act on.
 */
export async function archiveUnavailable(
  tx: DBConnection,
  jobId: string,
  may: (state: RecordState) => boolean = undecided,
) {
  const row = await tx
    .selectFrom('jobApplierApplications')
    .select(['jobId', 'version', 'dataJson'])
    .where('jobId', '=', jobId)
    .executeTakeFirst()
  if (!row || !may(JobState.parse(JSON.parse(row.dataJson)))) return false
  const archived = { reason: 'unavailable', by: 'app', atMs: Date.now() } as const
  return (await setArchived(tx, [row], true, archived)).length > 0
}
/** Archives or restores jobs, or gives archived ones another reason. Returns those it changed. */
async function setArchived(
  tx: DBConnection,
  jobs: z.infer<typeof TrackerArchiveInput>['jobs'],
  hidden: boolean,
  archived?: RecordState['archived'],
) {
  const changed: string[] = []
  for (const { jobId, version } of jobs) {
    const row = await tx
      .selectFrom('jobApplierApplications')
      .select(['dataJson', 'version'])
      .where('jobId', '=', jobId)
      .executeTakeFirstOrThrow(() => new ConflictError('Job not found. Refresh the tracker.'))
    const state = JobState.parse(JSON.parse(row.dataJson))
    if (!!state.hiddenFromTracker === hidden && state.archived?.reason === archived?.reason)
      continue
    if (version !== row.version) throw new ConflictError('The tracker changed. Refresh and retry.')
    await tx
      .updateTable('jobApplierApplications')
      .set({
        version: version + 1,
        dataJson: JSON.stringify({ ...state, hiddenFromTracker: hidden, archived }),
      })
      .where('jobId', '=', jobId)
      .where('version', '=', version)
      .returning('jobId')
      .executeTakeFirstOrThrow(() => new ConflictError('A newer tracker change was saved.'))
    changed.push(jobId)
  }
  return changed
}
/**
 * Keeps exactly which résumé and letter the person approved with a prepared application. It
 * replaces what they approved before, and it can be repeated.
 */
export async function saveApprovedDocuments(
  db: DBConnection,
  jobId: string,
  approved: NonNullable<RecordState['approved']>,
) {
  await db.transaction().execute(async (tx) => {
    const { dataJson, version } = await tx
      .selectFrom('jobApplierApplications')
      .select(['dataJson', 'version'])
      .where('jobId', '=', jobId)
      .executeTakeFirstOrThrow(() => new ConflictError('Job not found. Refresh the tracker.'))
    const state = { ...JobState.parse(JSON.parse(dataJson)), approved }
    await tx
      .updateTable('jobApplierApplications')
      .set({ version: version + 1, dataJson: JSON.stringify(state) })
      .where('jobId', '=', jobId)
      .execute()
  })
}
/**
 * Archives the jobs that a review just found out of scope, unless the person has acted on them.
 * Call it when the review arrives. A job that is not listed yet is archived when it is.
 */
export async function archiveOutOfScope(db: DBConnection, jobIds: string[]) {
  if (!jobIds.length) return { changed: 0 }
  return db.transaction().execute(async (tx) => {
    const rows = await tx
      .selectFrom('jobApplierApplications')
      .select(['jobId', 'version', 'dataJson'])
      .where('jobId', 'in', jobIds)
      .execute()
    const jobs = rows.filter(({ dataJson }) => undecided(JobState.parse(JSON.parse(dataJson))))
    for (const { jobId } of jobs) await unqueueScores(tx, jobId)
    return { changed: (await setArchived(tx, jobs, true)).length }
  })
}

export async function updateTracker(
  db: DBConnection,
  store: GoogleSheetsGateway,
  change: z.infer<typeof TrackerChange>,
  paths = jobApplierPaths(),
  fromWorker = false,
  workflowService?: SingletonServices['workflowService'],
) {
  if (change.confirmSubmission || change.patch?.status === 'Applied' || change.patch?.applied)
    return applicationWrite(
      change.jobId,
      () => commitTracker(db, store, change, paths, fromWorker, workflowService),
      paths,
    )
  return commitTracker(db, store, change, paths, fromWorker, workflowService)
}
async function commitTracker(
  db: DBConnection,
  store: GoogleSheetsGateway,
  change: z.infer<typeof TrackerChange>,
  paths: ReturnType<typeof jobApplierPaths>,
  fromWorker: boolean,
  workflowService: SingletonServices['workflowService'] | undefined,
) {
  const current = (await readTracker(db, store, paths)).jobs.find((j) => j.id === change.jobId)
  if (!current || current.version !== change.version)
    throw new ConflictError('The tracker changed. Refresh and retry.')
  const next = JobState.parse({ ...current, ...change.patch })
  next.completed = [...new Set(next.completed)]
  if (next.trackChoice === '') delete next.trackChoice
  else if (
    change.patch?.trackChoice &&
    !(await readTracks(db)).some(({ trackId }) => trackId === next.trackChoice)
  )
    throw new ConflictError('There is no such track. Read the tracks again.')
  // Who unticks a step takes back its approval. A new tick then stands for the text of that moment.
  if (!next.completed.includes('resume')) delete next.approved?.resumeSha256
  if (!next.completed.includes('letter')) delete next.approved?.letterVersion
  if (isSubmitted(current)) {
    if (
      change.confirmSubmission ||
      change.verification ||
      (change.request && change.request !== 'lead') ||
      next.applied !== current.applied ||
      (change.patch?.status &&
        ['New', 'Preparing', 'In review', 'In Review'].includes(next.status)) ||
      (['resume', 'form', 'letter'] as const).some(
        (step) => current.completed.includes(step) !== next.completed.includes(step),
      )
    )
      throw new ConflictError('Submitted applications cannot be reopened.')
  }
  const submitting =
    !isSubmitted(current) &&
    (!!change.confirmSubmission || next.status === 'Applied' || !!next.applied)
  if (
    submitting ||
    change.request === 'fill' ||
    change.verification ||
    (!current.completed.includes('resume') && next.completed.includes('resume'))
  )
    ensureResumeReady(paths.root, current.id, current.region)
  if (submitting) {
    if (
      change.request ||
      change.finish ||
      change.verification ||
      current.requests.some((r) => r.kind !== 'lead')
    )
      throw new ConflictError('Finish or cancel the active browser request first.')
    if (change.confirmSubmission && !/^Ready to submit/i.test(current.lastAction))
      throw new ConflictError('Recheck the application before recording it.')
    const now = new Date()
    markSubmitted(next)
    next.submittedAt = now.toISOString()
    next.applied = new Date(now.getTime() - now.getTimezoneOffset() * 60000)
      .toISOString()
      .slice(0, 10)
    next.lastAction = 'Submitted · ' + next.applied
  }
  if (change.patch?.completed?.includes('letter') && current.cover !== 'allowed')
    throw new Error('No cover letter field found.')
  if (
    next.profile &&
    !/^https:\/\/(?:[a-z]+\.)?linkedin\.com\/in\/[^/?#\s]+\/?(?:[?#].*)?$/i.test(next.profile)
  )
    throw new Error('Use a LinkedIn profile URL.')
  if (change.finish) {
    if (!next.requests.some((r) => r.token === change.finish?.token))
      throw new ConflictError('The browser request was superseded.')
    if (
      /ready (?:to submit|for Next)/i.test(change.finish.result) &&
      next.requests.some((r) => r.token === change.finish?.token && r.kind === 'fill') &&
      !change.verification
    )
      throw new ConflictError('Verify the filled fields before completing this request.')
    next.requests = next.requests.filter((r) => r.token !== change.finish?.token)
    next.lastAction = change.finish.result
  }
  // A browser handoff and a background worker commit the same per-page receipt.
  // Never infer filled rows from a saved answer or a page-level status string.
  if (change.verification) {
    const { formId, fieldIds, answerIds, url, nextAction, humanCheck } = change.verification
    const pending = current.requests.find((r) => r.kind === 'fill' && r.formId === formId)
    if (
      change.patch ||
      change.request ||
      current.applied ||
      current.status === 'Applied' ||
      pending?.token !== change.finish?.token ||
      (pending && !sameIds(pending.answerIds, answerIds))
    )
      throw new ConflictError('The fill request changed.')
    const page = await getSubmissionForm(store, current.id, formId, paths)
    const answers = verifiedAnswers(
      await listSubmissionQuestionTable(store, current.id, paths),
      formId,
      answerIds,
    )
    const documents = documentStates(current.id, current, paths)
    if (withheldDocument(page, documents))
      throw new ConflictError(
        'The résumé or cover letter of this form is not approved as it is now. Prepare and approve the application again.',
      )
    const plan = planFields(
      page,
      {
        answers,
        jobId: current.id,
        company: current.company,
        title: current.title,
        application: page.formUrl,
      },
      documents,
      paths,
    )
    if (
      formUrl(url) !== page.formUrl ||
      page.formUrl.includes('[redacted]') ||
      plan.size !== fieldIds.length ||
      new Set(fieldIds).size !== plan.size ||
      page.fields.some(
        (f, i) =>
          (f.required && !plan.has(i + 1)) || plan.has(i + 1) !== fieldIds.includes(f.fieldId),
      )
    )
      throw new ConflictError('The verified fields do not match this form.')
    const fields = fieldIds.map((fieldId) => ({
      fieldId,
      answerId: answers.find((a) => a.fieldId === fieldId)?.answerId,
    }))
    next.verifiedPages = [
      { formId, receiptId: pending?.token ?? randomUUID(), fields },
      ...(next.verifiedPages ?? []).filter((p) => p.formId !== formId),
    ]
    next.lastAction =
      nextAction === 'next'
        ? 'Page complete – ready for Next. ' +
          (humanCheck ? 'Only the human check is left for you. ' : '') +
          'After advancing, use Capture next page.'
        : 'Ready to submit – form complete' +
          (humanCheck ? '. Only the human check is left for you.' : '')
  }
  if (change.request) {
    const kind = change.request
    let answerIds = change.answerIds ?? []
    if (kind === 'fill') {
      if (!change.formId) throw new Error('Select a form page.')
      const fields = await listSubmissionQuestionTable(store, current.id, paths)
      answerIds = [...new Set([...answerIds, ...answeredBySetting(fields, change.formId)])]
      verifiedAnswers(fields, change.formId, answerIds)
    }
    next.requests = next.requests.filter((r) => r.kind !== kind || r.formId !== change.formId)
    next.requests.push({
      kind,
      token: randomUUID(),
      answerIds,
      formId: change.formId,
      createdAt: new Date().toISOString(),
    })
    next.lastAction = ''
  }
  // Reading the listing needs the browser. Without an assistant for it, nothing is queued.
  const download =
    !previewMode() &&
    !(installedAssistants().length && automationRefusal()) &&
    !current.selected &&
    next.selected &&
    !current.downloaded &&
    !current.hiddenFromTracker &&
    !change.request &&
    !submitting &&
    !isSubmitted(current) &&
    // Any site's listing, as long as this job's ID is the one its address gives.
    URL.canParse(current.url) &&
    jobIdFor(current.url) === current.id
      ? { jobId: current.id, requestId: randomUUID() }
      : undefined
  // The person's own choice beats any mail sent before it.
  if (next.status !== current.status && (!submitting || change.patch?.status)) {
    next.statusSetAt = Date.now()
    next.baseline = { status: next.status, at: next.statusSetAt }
  }
  const snapshot = submitting
    ? await snapshotSubmission(
        { kysely: db, catalogSheets: store, workflowService },
        current,
        paths,
      )
    : undefined

  const version = change.version + 1,
    dataJson = JSON.stringify(next)
  const row = { ...current, ...next, version, ...completion(next.completed, current.cover) }
  const completing = !current.completed.includes('resume') && next.completed.includes('resume')
  const evidence =
    completing && current.downloaded
      ? await resumeEvidence(store, paths, current.id, version, change.resumeCriteria)
      : []
  const ticket = await db.transaction().execute(async (tx) => {
    await tx
      .updateTable('jobApplierApplications')
      .set({ version, dataJson })
      .where('jobId', '=', current.id)
      .where('version', '=', change.version)
      .returning('version')
      .executeTakeFirstOrThrow(() => new ConflictError('A newer tracker change was saved.'))
    if (submitting) await recordChoice(tx, current.id, 'apply', current)
    if (current.selected !== next.selected)
      await recordChoice(tx, current.id, next.selected ? 'star' : 'unstar', current)
    if (snapshot) {
      await tx
        .insertInto('jobApplierSubmissions')
        .values({
          jobId: current.id,
          submittedAt: next.submittedAt!,
          snapshotJson: JSON.stringify(snapshot),
        })
        .execute()
      await tx
        .updateTable('jobApplierCodexRuns')
        .set({ reason: 'cancelled', updatedAt: Date.now() })
        .where('jobId', '=', current.id)
        .where('kind', '!=', 'lead')
        .where('state', 'in', ['running', 'queued', 'blocked'])
        .execute()
    }
    if (current.selected && !next.selected) {
      await tx
        .updateTable('jobApplierCodexRuns')
        .set({ reason: 'cancelled', updatedAt: Date.now() })
        .where('jobId', '=', current.id)
        .where('kind', '=', 'download')
        .where('state', 'in', ['queued', 'running', 'blocked'])
        .execute()
    }
    if (download) await enqueue(tx, { ...download, kind: 'download' })
    await saveResumeEvidence(tx, evidence)
    if (change.finish && !fromWorker) {
      const { token, checked } = change.finish
      if (!checked) await stopRun(tx, token)
      else if (!(await confirmRun(tx, token)))
        throw new ConflictError('The browser request changed.')
    }
    if (change.request) {
      for (const prior of current.requests)
        if (!next.requests.some((r) => r.token === prior.token)) await stopRun(tx, prior.token)
      const request = next.requests.at(-1)!
      await enqueue(tx, { jobId: current.id, requestId: request.token, kind: request.kind })
    }
    if (!submitting) return undefined
    // Mail already filed here counts the same as mail read after the submission.
    const replayed = await applyMail(tx, current.id, { keepWithoutMail: true })
    if (replayed) Object.assign(row, replayed.state, { version: replayed.version })
    return queueCompany(tx, row)
  })
  await recordOutcomes(db, current, next, paths)
  const action = change.request
    ? { jobId: current.id, requestId: next.requests.at(-1)!.token }
    : download
  const letterChecked = !current.completed.includes('letter') && next.completed.includes('letter')
  return { ...row, ticket, action, letterChecked }
}
export async function browserWork(
  db: DBConnection,
  store: GoogleSheetsGateway,
  input: z.infer<typeof BrowserWorkInput>,
  paths = jobApplierPaths(),
) {
  const job = (await readTracker(db, store, paths)).jobs.find((j) => j.id === input.jobId)
  const request = job?.requests.find((r) => r.token === input.token)
  if (!job || !request) throw new ConflictError('Browser request is no longer pending.')
  if (request.kind !== 'lead' && isSubmitted(job)) throw new ConflictError('Application submitted.')
  if (request.kind === 'fill') ensureResumeReady(paths.root, job.id, job.region)
  const answers =
    request.kind === 'fill' && request.formId
      ? verifiedAnswers(
          await listSubmissionQuestionTable(store, job.id, paths),
          request.formId,
          request.answerIds,
        )
      : []
  const application =
    request.kind === 'fill'
      ? ((await listSubmissionQuestionTable(store, job.id, paths)).find(
          (q) => q.formId === request.formId,
        )?.formUrl ?? '')
      : job.application
  return {
    jobId: job.id,
    version: job.version,
    title: job.title,
    company: job.company,
    url: job.url,
    application,
    request,
    answers,
  }
}
