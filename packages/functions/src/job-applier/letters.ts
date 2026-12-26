import { parentSnapshot, renderDraft, hasEditor } from './drafts.js'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { load } from 'cheerio'
import { assembleResume } from './resumes.js'
import {
  archiveLetterPdf,
  pathExists,
  desktopPdf,
  readPrivate,
  realPath,
  applicationFolder,
  archivePath,
  defaultRegion,
  digest,
  fingerprint,
  jobApplierPaths,
  latestVersion,
  loadCatalog,
  loadJob,
  lockedApplication,
  readJson,
  within,
  writeJson,
  writePrivate,
  type JobApplierPaths,
  type JobRecord,
  type Region,
} from './storage.js'

type Example = { text: string; requires?: string[] }
type Searchable = Example & { keywords: string[] }
type Story = Searchable & { topic: string; question: string }
type LetterProfile = {
  checked: string
  linkedin: string
  stories: Story[]
  facts: Searchable[]
  management: Example
  technical: Example
}
type Brief = { archive?: string; focus?: string; opening?: string; question?: string }

export type LetterDraft = {
  edited?: boolean
  region: Region
  source: string
  checked: string
  contact: { name: string; email: string; website: string }
  company: string
  title: string
  saved: string
  text: string
  date: string
}

export type LetterState = LetterDraft & { version: string; stale: boolean }

export type LetterInfo = {
  id: string
  company: string
  title: string
  region: Region | ''
  market?: string
  drafted: boolean
}

export type LetterPayload = { region?: Region; version?: string; text?: string }
export type LetterExport = {
  pdf: string
  sha256: string
  region: Region
  version: string
  source: string
}

function localDate(): string {
  const date = new Date()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${date.getFullYear()}-${month}-${day}`
}

export function letterInputs(
  id: string,
  job: JobRecord,
  region: Region,
  paths: JobApplierPaths,
  useMain = false,
) {
  const profile = readJson<LetterProfile>(join(paths.local, 'letter-profile.json'))
  const listing = readPrivate(archivePath(id, job, paths)).toString('utf8')
  const archive = load(listing)
  // Follow the same whitespace normalization as the original archive parser.
  const text = ($: ReturnType<typeof load>, root: string): string => {
    const scope = $(root)
    return scope
      .find('*')
      .add(scope)
      .contents()
      .filter((_, node) => node.type === 'text')
      .map((_, node) => ('data' in node ? node.data : ''))
      .get()
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim()
  }
  const description = text(archive, 'article')
  if (!description) throw new Error('This archive has no job description.')
  const release = assembleResume(region, {}, paths, id)
  if (!('release' in release))
    throw new Error('Install the verified regional résumé before generating a letter.')
  const linkedin = profile.linkedin.replace(/^https?:\/\/(?:www\.)?/, '').replace(/\/+$/, '')
  if (!linkedin || !release.html.includes(linkedin))
    throw new Error('LinkedIn profile and résumé do not match.')
  const key = region === 'EU' ? 'eu' : 'us'
  const main = useMain && hasEditor(key, paths.root) ? parentSnapshot(key, paths.root, id) : null
  const cv = load(main ? renderDraft(main.template, main.fields) : release.html)
  const name = text(cv, 'h1')
  const email = cv('a[href^="mailto:"]').first().attr('href')?.slice(7)
  const website = cv('a[href^="https://"]')
    .first()
    .attr('href')
    ?.match(/^https:\/\/([^/"]+)/)?.[1]
  if (!name || !email || !website) throw new Error('The verified résumé lacks contact information.')
  const version = latestVersion(job)
  const saved = readJson<Brief>(join(applicationFolder(id, paths), 'letter-brief.json'), {})
  const brief = saved.archive === version.path ? saved : {}
  const inputs = [
    region,
    release.edited ? digest(release.html) : release.release.sha256,
    digest(listing),
    profile,
    ...(Object.keys(brief).length ? [brief] : []),
    job.company,
    job.title,
  ]
  const draft: LetterDraft = {
    region,
    source: fingerprint(inputs, true),
    checked: profile.checked,
    contact: { name, email, website },
    company: job.company,
    title: job.title,
    saved: version.saved.slice(0, 10),
    text: '',
    date: localDate(),
  }
  cv('script,style,noscript,header').remove()
  cv('li,p,article,section,h1,h2,div,br').append('\n')
  const resume = cv('body')
    .text()
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .join('\n')
  const profileFacts = [...profile.stories, ...profile.facts, profile.management, profile.technical]
    .filter(
      (item) =>
        item &&
        (item.requires ?? []).every((anchor) =>
          resume.toLowerCase().includes(anchor.toLowerCase()),
        ),
    )
    .map((item) => item.text)
  return { draft, resume, description, profileFacts, brief }
}

function sources(id: string, job: JobRecord, region: Region, paths: JobApplierPaths) {
  return letterInputs(id, job, region, paths).draft
}

function info(id: string, job: JobRecord, paths: JobApplierPaths): LetterInfo {
  const folder = applicationFolder(id, paths)
  const draftFile = join(folder, 'cover-letter.json')
  const draft = readJson<Partial<LetterDraft>>(draftFile, {})
  const review = readJson<{ region?: Region }>(join(folder, 'review.json'), {})
  return {
    id,
    company: job.company,
    title: job.title,
    region: draft.region || review.region || defaultRegion(job),
    market: job.review?.market,
    drafted: !!draft.text?.trim(),
  }
}

export async function listLetters(paths = jobApplierPaths()): Promise<LetterInfo[]> {
  return Object.entries(loadCatalog(paths))
    .filter(([, job]) => job.versions?.length)
    .map(([id, job]) => info(id, job, paths))
}

export async function readArchive(id: string, paths = jobApplierPaths()): Promise<string> {
  const job = loadJob(id, paths)
  return readPrivate(archivePath(id, job, paths)).toString('utf8')
}

export async function verifyLetterRevision(
  id: string,
  version: string,
  region?: Region,
  paths = jobApplierPaths(),
): Promise<void> {
  const folder = applicationFolder(id, paths)
  await lockedApplication(folder, () => {
    const { current, version: actualVersion } = readDraft(id, paths)
    if (
      !current ||
      actualVersion !== version ||
      (region && current.region !== region) ||
      current.source !== sources(id, loadJob(id, paths), current.region, paths).source
    ) {
      throw new Error('Review the exact cover letter revision before continuing.')
    }
  })
}

export async function verifiedLetterExport(
  id: string,
  region: Region,
  paths = jobApplierPaths(),
): Promise<LetterExport> {
  const folder = applicationFolder(id, paths)
  return lockedApplication(folder, () => {
    const draft = readDraft(id, paths)
    const record = currentPdf(id, draft, paths)
    const source = sources(id, loadJob(id, paths), region, paths).source
    const reviewed = readJson<string | null>(join(folder, 'letter-upload-review.json'), null)
    if (
      !record ||
      record.region !== region ||
      (record.source !== source &&
        reviewed !== fingerprint([id, region, source, draft.version, record.sha256]))
    ) {
      throw new Error('Letter changed. Preview and export it again before attaching.')
    }
    return record
  })
}

type Edit = 'open' | 'generate' | 'save'
type Render = 'preview' | 'export'

/** Called under the application lock when the workflow prepares a packet. */
export function openLetterLocked(
  id: string,
  payload: LetterPayload,
  paths: JobApplierPaths,
): LetterState {
  return editState('open', id, payload, paths)
}

export function readDraft(id: string, paths: JobApplierPaths) {
  const folder = applicationFolder(id, paths)
  const file = join(folder, 'cover-letter.json')
  const raw = pathExists(file) ? readPrivate(file).toString('utf8') : ''
  return {
    folder,
    file,
    raw,
    version: digest(raw),
    current: raw ? (JSON.parse(raw) as LetterDraft) : undefined,
  }
}

function verifyEditVersion(payload: LetterPayload, previous: ReturnType<typeof readDraft>): void {
  if (payload.version !== previous.version) {
    throw new Error('Draft changed elsewhere. Copy your edits and reopen the letter.')
  }
}

function editState(
  action: Edit,
  id: string,
  payload: LetterPayload,
  paths: JobApplierPaths,
): LetterState {
  const job = loadJob(id, paths)
  const previous = readDraft(id, paths)
  if (action !== 'open') verifyEditVersion(payload, previous)
  const current = previous.current
  const region = payload.region || current?.region || info(id, job, paths).region
  if (region !== 'US' && region !== 'EU')
    throw new Error('Choose the US or EU résumé for this location.')
  const effective = action === 'generate' ? region : (current?.region ?? region)
  const base = sources(id, job, effective, paths)
  let next = current ?? base
  if (action === 'generate') {
    if (!payload.text?.trim() || payload.text.length > 12000)
      throw Error('No reviewed letter was provided.')
    next = { ...base, text: payload.text }
  }
  if (action === 'save') {
    if (!current) throw new Error('Open the draft before editing.')
    if (payload.region && payload.region !== current.region)
      throw new Error('Generate a new draft to change its region.')
    if (
      typeof payload.text !== 'string' ||
      payload.text.length > 12_000 ||
      payload.text.includes('\0')
    ) {
      throw new Error('Invalid draft or over 12,000 characters.')
    }
    if (payload.text !== current.text) next = { ...current, text: payload.text, edited: true }
  }
  // Existing draft encodings form part of prior export checksums. Opening a
  // draft preserves its exact bytes, including formatting written by Python.
  const raw = next === current ? previous.raw : JSON.stringify(next, null, 2)
  if (raw !== previous.raw) {
    if (previous.raw) {
      writePrivate(
        join(previous.folder, 'letter-history', Date.now() + '-' + randomUUID() + '.json'),
        previous.raw,
      )
    }
    // Retire only our own verified file before committing a newer revision.
    // The attachment path must never keep pointing at an older draft.
    const obsolete = currentPdf(id, previous, paths)
    if (obsolete) archiveLetterPdf(previous.folder, obsolete.pdf, previous.version)
    writePrivate(previous.file, raw)
  }
  return { ...next, version: digest(raw), stale: next.source !== base.source }
}

export async function letters(
  action: 'list',
  id?: string,
  payload?: LetterPayload,
  paths?: JobApplierPaths,
): Promise<LetterInfo[]>
export async function letters(
  action: 'archive',
  id: string,
  payload?: LetterPayload,
  paths?: JobApplierPaths,
): Promise<string>
export async function letters(
  action: Edit,
  id: string,
  payload?: LetterPayload,
  paths?: JobApplierPaths,
): Promise<LetterState>
export async function letters(
  action: Render,
  id: string,
  payload?: LetterPayload,
  paths?: JobApplierPaths,
): Promise<Buffer>
export async function letters(
  action: 'list' | 'archive' | Edit | Render,
  id = '',
  payload: LetterPayload = {},
  paths = jobApplierPaths(),
): Promise<LetterInfo[] | string | LetterState | Buffer> {
  if (action === 'list') return listLetters(paths)
  if (action === 'archive') return readArchive(id, paths)
  loadJob(id, paths)
  const folder = applicationFolder(id, paths)
  return lockedApplication(folder, async () => {
    if (action === 'open' || action === 'generate' || action === 'save')
      return editState(action, id, payload, paths)
    const previous = readDraft(id, paths)
    verifyEditVersion(payload, previous)
    const current = previous.current
    if (!current?.text.trim()) throw new Error('Write a letter before previewing it.')
    if (payload.region && payload.region !== current.region)
      throw new Error('Generate a new draft to change its region.')
    if (
      action === 'export' &&
      current.source !== sources(id, loadJob(id, paths), current.region, paths).source
    ) {
      throw new Error('Sources changed. Review and refresh the draft before export.')
    }
    const data = await render(current, action === 'preview')
    if (action === 'export') publish(id, current, previous.version, data, paths)
    return data
  })
}

async function render(current: LetterDraft, preview: boolean) {
  const local = desktopPdf({ draft: current, preview })
  if (local) return local
  const { renderLetterPdf, previewLetterPdf } = await import('./pdf.js')
  const pdf = await renderLetterPdf(current)
  return preview ? previewLetterPdf(pdf) : pdf
}
function pdfPath(id: string, current: LetterDraft, paths: JobApplierPaths) {
  const name = current.contact.name.trim().replace(/\s+/g, '-')
  if (!name || /[/\\\0]/.test(name)) throw new Error('Invalid name.')
  return join(paths.applier, id, 'output/pdf', name + '-Cover-Letter.pdf')
}
function publish(
  id: string,
  current: LetterDraft,
  version: string,
  data: Buffer,
  paths: JobApplierPaths,
) {
  const path = pdfPath(id, current, paths)
  writePrivate(path, data)
  const record: LetterExport = {
    pdf: path,
    sha256: digest(data),
    version,
    region: current.region,
    source: current.source,
  }
  writeJson(join(applicationFolder(id, paths), 'letter-export.json'), record)
}

type Snapshot = ReturnType<typeof readDraft>
function currentPdf(id: string, draft: Snapshot, paths: JobApplierPaths) {
  const { current, version, folder } = draft
  if (!current?.text.trim()) return
  try {
    const record = readJson<LetterExport | null>(join(folder, 'letter-export.json'), null)
    if (
      !record ||
      record.version !== version ||
      record.region !== current.region ||
      record.source !== current.source ||
      record.pdf !== pdfPath(id, current, paths)
    )
      return
    const pdf = realPath(record.pdf)
    if (
      !within(pdf, realPath(join(paths.applier, id))) ||
      digest(readPrivate(pdf)) !== record.sha256
    )
      return
    return { ...record, pdf }
  } catch {
    // Missing or damaged files are recoverable from the saved editor revision.
    return
  }
}

function pdfTask(folder: string) {
  return join(folder, 'letter-pdf-task.json')
}
function taskState(draft: Snapshot) {
  const task = readJson<{ version: string; state: 'failed' | 'queued'; at: number } | null>(
    pdfTask(draft.folder),
    null,
  )
  if (
    task?.version === draft.version &&
    Date.now() - task.at < (task.state === 'failed' ? 300000 : 20000)
  )
    return task.state
}

export function letterPdfStatus(id: string, paths = jobApplierPaths()) {
  const draft = readDraft(id, paths)
  if (!draft.current?.text.trim()) return 'empty'
  if (currentPdf(id, draft, paths)) return 'ready'
  return taskState(draft) === 'failed' ? 'failed' : 'pending'
}

// A short lease coalesces overlapping recovery scans. Explicit changes can
// immediately retry a checked revision even if a previous attempt failed.
export function claimLetterPdf(id: string, explicit: boolean, paths = jobApplierPaths()) {
  const folder = applicationFolder(id, paths)
  return lockedApplication(folder, () => {
    const draft = readDraft(id, paths)
    if (
      !draft.current?.text.trim() ||
      currentPdf(id, draft, paths) ||
      (!explicit && taskState(draft))
    )
      return
    const { version } = draft
    writeJson(pdfTask(folder), { version, state: 'queued', at: Date.now() })
    return { id, version }
  })
}

// Local rendering never approves a changed source for submission. The original
// source stays bound to the PDF and verifiedLetterExport checks it at handoff.
export async function syncLetterPdf(
  id: string,
  version: string,
  enabled: () => Promise<boolean>,
  paths = jobApplierPaths(),
) {
  const draft = readDraft(id, paths)
  const { current, folder } = draft
  if (!current?.text.trim() || draft.version !== version || !(await enabled())) return 'skipped'
  if (currentPdf(id, draft, paths)) return 'ready'
  try {
    const data = await render(current, false)
    return await lockedApplication(folder, async () => {
      const latest = readDraft(id, paths)
      if (latest.version !== version || !(await enabled())) return 'skipped' as const
      if (!currentPdf(id, latest, paths)) publish(id, current, version, data, paths)
      return 'ready' as const
    })
  } catch (error) {
    if (readDraft(id, paths).version === version)
      writeJson(pdfTask(folder), { version, state: 'failed', at: Date.now() })
    throw error
  }
}

export async function adoptLetter(
  proposal: import('zod').infer<typeof import('./outline.schemas.js').Proposal>,
  requirements: import('zod').infer<typeof import('./requirement.schemas.js').RequirementQuote>[],
  paths = jobApplierPaths(),
) {
  const { id, region, source, text, version, validation } = proposal
  return lockedApplication(applicationFolder(id, paths), () => {
    if (!proposal.eligible || source !== sources(id, loadJob(id, paths), region, paths).source)
      throw Error('The evidence changed during review.')
    const previous = readDraft(id, paths)
    const saved =
      previous.current?.text === text && previous.current.source === source
        ? { ...previous.current, version: previous.version, stale: false }
        : editState('generate', id, { region, text, version }, paths)
    const criteria = requirements.map((r) => ({
      text: r.text,
      quote: r.quote,
      group: r.importance === 'preferred' ? 'preferred' : 'core',
    }))
    if (criteria.length)
      writeJson(join(previous.folder, 'assessment-letter.json'), {
        jobId: id,
        document: 'letter',
        text,
        criteria,
        findings: validation.findings,
        pending: false,
        revision: randomUUID(),
      })
    return saved
  })
}
