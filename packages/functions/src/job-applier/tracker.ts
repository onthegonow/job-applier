import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import type { Kysely } from 'kysely'
import type { DB } from '#job-db/schema.gen.js'
import type { z } from 'zod'
import { ConflictError } from '#pikku/error'
import { listSubmissionQuestionTable } from './forms.js'
import type { GoogleSheetsGateway } from './google-sheets.js'
import {
  jobApplierPaths,
  loadCatalog,
  readJson,
  applicationFolder,
  defaultRegion,
  type JobRecord,
} from './storage.js'
import type { PostingReview } from './scout.schemas.js'
import { trackerHeaders } from './sheets-plan.js'
import {
  JobState,
  type TrackerChange,
  type TrackerRow,
  type BrowserWorkInput,
} from './tracker.schemas.js'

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
const coverPattern =
  /\b(?:cover[\s-]*letter|motivation(?:al)? letter|letter of motivation|anschreiben|lettre de motivation)\b/i
export function coverStatus(
  fields: Pick<Questions[number], 'observedQuestion' | 'kind'>[],
): Row['cover'] {
  return fields.some(
    ({ kind, observedQuestion }) =>
      ['file', 'text', 'textarea', 'url'].includes(kind) &&
      coverPattern.test(observedQuestion) &&
      !/\b(?:do not|don’t|don't|cannot|no cover letter(?:s)? (?:accepted|allowed)|not accepted|not permitted)\b/i.test(
        observedQuestion,
      ),
  )
    ? 'allowed'
    : fields.length
      ? 'unavailable'
      : 'unknown'
}
export async function permitsLetter(store: GoogleSheetsGateway, id: string) {
  return coverStatus(await listSubmissionQuestionTable(store, id)) === 'allowed'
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
function localCells(id: string, job: ArchiveJob) {
  const r = job.review
  return [
    job.title,
    job.company,
    job.score,
    r?.track === false ? 'Untracked' : 'New',
    r?.direct,
    r?.fit,
    r?.tags?.join(', '),
    r?.location ?? r?.market,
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
export async function readTracker(
  db: DBConnection,
  store: GoogleSheetsGateway,
  paths = jobApplierPaths(),
) {
  const [sheets, states, questions] = await Promise.all([
    db.selectFrom('jobApplierWorkbook').selectAll().where('name', '!=', 'Job Boards').execute(),
    db.selectFrom('jobApplierTracker').selectAll().execute(),
    listSubmissionQuestionTable(store, undefined, paths),
  ])
  const grids = sheets.map((s) => JSON.parse(s.gridJson) as Grid)
  const data = (name: string) => grids.find((s) => s.name === name)
  const grid = data('Opportunities')
  const sources = new Map<string, string[]>()
  for (const row of grid?.display.slice(1) ?? [])
    if (/^\d+$/.test(row[17])) sources.set(row[17], row)
  const catalog: Record<string, ArchiveJob> = loadCatalog(paths)
  const jobs: Row[] = []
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
    const url = validLink(job?.url) || 'https://www.linkedin.com/jobs/view/' + id + '/'
    const domain = new URL(url).hostname.replace(/^www\./, '')
    const source =
      job?.source?.trim() || (/(^|\.)linkedin\.com$/i.test(domain) ? 'LinkedIn' : domain)
    cells[9] = source
    const contact = data('Networking')?.display.find((row) => row[10] === id)
    const saved = states.find((row) => row.jobId === id)
    const fields = questions.filter((q) => q.jobId === id)
    const cover = coverStatus(fields)
    const target = readJson<{ application?: string; submitted?: { confirmed?: string } }>(
      join(applicationFolder(id, paths), 'target.json'),
      {},
    )
    const state: RecordState = saved
      ? JobState.parse(JSON.parse(saved.dataJson))
      : {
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
    if (target.submitted?.confirmed && !state.applied) {
      state.applied = target.submitted.confirmed.slice(0, 10)
      state.status = 'Applied'
    }
    const score = Number(cells[2])
    cells[3] = state.status
    cells[18] = state.applied
    cells[19] = state.notes
    cells[24] = String(state.selected)
    const region = job ? defaultRegion(job) : ''
    jobs.push({
      ...state,
      id,
      version: saved?.version ?? 0,
      title: cells[0],
      company: cells[1],
      location: cells[7] ?? '',
      score: cells[2] && Number.isFinite(score) ? score : null,
      url,
      source,
      region,
      application: validLink(target.application) || validLink(fields[0]?.formUrl),
      archived: Boolean(job?.versions.length),
      cells,
      cover,
      pages: new Set(fields.map((f) => f.formId)).size,
      ...completion(state.completed, cover),
    })
  }
  return {
    jobs,
    headers: [...trackerHeaders],
    importedAt: sheets[0]?.importedAt ?? '',
    tabs: grids.map((g) => ({
      name: g.name,
      rows: g.values.slice(1).filter((row) => row.some(Boolean)).length,
    })),
  }
}
export function verifiedAnswers(fields: Questions, formId: string, ids: string[]) {
  const selected = fields.filter(
    (f) => f.formId === formId && f.answer && ids.includes(f.answer.answerId),
  )
  if (!ids.length || selected.length !== ids.length || new Set(ids).size !== ids.length)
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
      /\b(consent|privacy policy|acknowledge|certify|agree to|terms of)\b/i.test(f.observedQuestion)
    )
      throw new ConflictError('Only reviewed job answers may be filled automatically.')
    return {
      label: f.observedQuestion,
      context: f.context,
      kind: f.kind,
      options: f.options,
      answer: a.answer,
    }
  })
}
export async function updateTracker(
  db: DBConnection,
  store: GoogleSheetsGateway,
  change: z.infer<typeof TrackerChange>,
  paths = jobApplierPaths(),
) {
  const current = (await readTracker(db, store, paths)).jobs.find((j) => j.id === change.jobId)
  if (!current || current.version !== change.version)
    throw new ConflictError('The tracker changed. Refresh and retry.')
  const next = JobState.parse({ ...current, ...change.patch })
  next.completed = [...new Set(next.completed)]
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
    next.requests = next.requests.filter((r) => r.token !== change.finish?.token)
    next.lastAction = change.finish.result
  }
  if (change.request) {
    const kind = change.request
    const answerIds = change.answerIds ?? []
    if (kind === 'fill') {
      if (!change.formId) throw new Error('Select a form page.')
      verifiedAnswers(
        await listSubmissionQuestionTable(store, current.id, paths),
        change.formId,
        answerIds,
      )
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
  const version = change.version + 1,
    dataJson = JSON.stringify(next)
  const written = await db
    .insertInto('jobApplierTracker')
    .values({ jobId: current.id, version, dataJson })
    .onConflict((c) =>
      c
        .column('jobId')
        .doUpdateSet({ version, dataJson })
        .where('jobApplierTracker.version', '=', change.version),
    )
    .returning('version')
    .executeTakeFirst()
  if (!written) throw new ConflictError('A newer tracker change was saved.')
  return { ...current, ...next, version, ...completion(next.completed, current.cover) }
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

// The template's first two rows are the attribution and column names.
// Preserve the original cell text separately from its clickable target.
export async function readJobBoards(db: DBConnection) {
  const record = await db
    .selectFrom('jobApplierWorkbook')
    .select('gridJson')
    .where('name', '=', 'Job Boards')
    .executeTakeFirst()
  if (!record) return { boards: [] }
  const grid = JSON.parse(record.gridJson) as Grid & { links?: (string | null)[][] }
  return {
    boards: grid.values.slice(2).map((row, index) => {
      const cells = Array.from({ length: 7 }, (_, i) => String(row[i] ?? ''))
      const links = grid.links?.[index]
      let url = ''
      for (const candidate of [links?.[1], links?.[0], cells[1]]) {
        if (!candidate || !/^https?:\/\//i.test(candidate)) continue
        try {
          const parsed = new URL(candidate)
          if (!parsed.username && !parsed.password) {
            url = parsed.href
            break
          }
        } catch {
          continue
        }
      }
      return { id: String(index + 3), cells, url }
    }),
  }
}
