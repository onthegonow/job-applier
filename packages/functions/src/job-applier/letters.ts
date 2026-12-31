import type { SingletonServices } from '../application-types.js'
import { jobRegion, soleRegion } from './drafts.js'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { load } from 'cheerio'
import { generatedLetter, keepGeneratedLetter, type GeneratedLetter } from './generated-letter.js'
import { resumeContact } from './resume-contact.js'
import { assembleResume } from './resumes.js'
import {
  archiveLetterPdf,
  pathExists,
  desktopPdf,
  readPrivate,
  realPath,
  applicationFolder,
  archivePath,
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
  contact: { name: string; email: string; website: string; phone?: string }
  company: string
  title: string
  saved: string
  text: string
  date: string
}

export type LetterState = LetterDraft & {
  version: string
  stale: boolean
  generated?: Omit<GeneratedLetter, 'draft'> & { text: string }
}

export type LetterInfo = {
  id: string
  company: string
  title: string
  region: Region | ''
  market?: string
  drafted: boolean
}

export type LetterPayload = {
  region?: Region
  version?: string
  text?: string
  /** The generation whose changes the page shows, and whether some still wait. */
  run?: string
  open?: boolean
}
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

export function letterInputs(id: string, job: JobRecord, region: Region, paths: JobApplierPaths) {
  const profileFile = join(paths.local, 'letter-profile.json')
  // The main résumé needs no other source.
  const profile = pathExists(profileFile) ? readJson<LetterProfile>(profileFile) : null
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
  if (profile) {
    const linkedin = profile.linkedin.replace(/^https?:\/\/(?:www\.)?/, '').replace(/\/+$/, '')
    if (!linkedin || !release.html.includes(linkedin))
      throw new Error('LinkedIn profile and résumé do not match.')
  }
  // The job's own copy, or its parent when there is none.
  const page = release.html
  const cv = load(page)
  // A résumé set up by hand can have these as plain text.
  const top = resumeContact(page)
  const name = text(cv, 'h1') || top['full name']
  const email = cv('a[href^="mailto:"]').first().attr('href')?.slice(7) || top.email
  const link = cv('a[href^="https://"]').first().attr('href') ?? top.linkedin
  // A profile link is no use without its path.
  const website = profile
    ? link?.match(/^https:\/\/([^/"]+)/)?.[1]
    : (link?.replace(/^https:\/\/(?:www\.)?/, '').replace(/\/+$/, '') ?? '')
  if (!name || !email || website === undefined)
    throw new Error(
      profile
        ? 'The verified résumé lacks contact information.'
        : 'Add your name and email address to the main résumé first.',
    )
  const phone = text(cv, 'header a[href^="tel:"]:first') || top.phone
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
    checked: profile?.checked ?? '',
    contact: { name, email, website, ...(phone && { phone }) },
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
  const profileFacts = (
    profile ? [...profile.stories, ...profile.facts, profile.management, profile.technical] : []
  )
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

/** Names the posting, résumé and facts a letter for this job would be written from now. */
export const letterSource = (id: string, region: Region, paths: JobApplierPaths) =>
  sources(id, loadJob(id, paths), region, paths).source

function info(
  id: string,
  job: JobRecord,
  paths: JobApplierPaths,
  sole = soleRegion(paths.root),
): LetterInfo {
  const folder = applicationFolder(id, paths)
  const draftFile = join(folder, 'cover-letter.json')
  const draft = readJson<Partial<LetterDraft>>(draftFile, {})
  const review = readJson<{ region?: Region }>(join(folder, 'review.json'), {})
  return {
    id,
    company: job.company,
    title: job.title,
    region: draft.region || review.region || jobRegion(id, job, paths, sole),
    market: job.review?.market,
    drafted: !!draft.text?.trim(),
  }
}

export async function listLetters(paths = jobApplierPaths()): Promise<LetterInfo[]> {
  const sole = soleRegion(paths.root)
  return Object.entries(loadCatalog(paths))
    .filter(([, job]) => job.versions?.length)
    .map(([id, job]) => info(id, job, paths, sole))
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

type Edit = 'open' | 'save'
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
  generated?: GeneratedLetter,
): LetterState {
  const job = loadJob(id, paths)
  const previous = readDraft(id, paths)
  if (action !== 'open') verifyEditVersion(payload, previous)
  const { current } = previous
  let open = !!generated?.open
  const region = payload.region || current?.region || info(id, job, paths).region
  if (region !== 'US' && region !== 'EU')
    throw new Error('Choose the US or EU résumé for this location.')
  const base = sources(id, job, current?.region ?? region, paths)
  let next = current ?? base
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
    // An older page does not know of the newest letter, so what it saves decides nothing about it.
    const shown = !!generated && payload.run === generated.run
    // Accepted changes were made from what the new letter was. What is typed on an empty page is
    // made from what is there now, not when it was first opened.
    const from = !current.text.trim() ? base : shown && generated!.open ? generated!.draft : current
    if (payload.text !== current.text) next = { ...from, text: payload.text, edited: true }
    // Taking a decision back opens it again.
    if (shown) open = payload.open ?? open
  }
  // Existing draft encodings form part of prior export checksums. Opening a
  // draft preserves its exact bytes, including formatting written by Python.
  const version = next === current ? previous.version : keepDraft(id, previous, next, paths)
  return {
    ...next,
    version,
    stale: !!next.text.trim() && next.source !== base.source,
    ...(generated && {
      generated: {
        ...{ run: generated.run, open, text: generated.draft.text },
        ...{ reused: generated.reused, adapted: generated.adapted },
      },
    }),
  }
}

/** Saves the next revision of a letter. The one before it stays in the history. */
function keepDraft(id: string, previous: Snapshot, next: LetterDraft, paths: JobApplierPaths) {
  const raw = JSON.stringify(next, null, 2)
  if (raw !== previous.raw) {
    if (previous.raw) {
      writePrivate(
        join(
          previous.folder,
          'letter-history',
          Date.now() + '-' + previous.version.slice(0, 12) + '.json',
        ),
        previous.raw,
      )
    }
    // Retire only our own verified file before committing a newer revision.
    // The attachment path must never keep pointing at an older draft.
    const obsolete = currentPdf(id, previous, paths)
    if (obsolete) archiveLetterPdf(previous.folder, obsolete.pdf, previous.version)
    writePrivate(previous.file, raw)
  }
  return digest(raw)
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
  generated?: GeneratedLetter,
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
  generated?: GeneratedLetter,
): Promise<LetterInfo[] | string | LetterState | Buffer> {
  if (action === 'list') return listLetters(paths)
  if (action === 'archive') return readArchive(id, paths)
  loadJob(id, paths)
  const folder = applicationFolder(id, paths)
  return lockedApplication(folder, async () => {
    if (action === 'open' || action === 'save')
      return editState(action, id, payload, paths, generated)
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
    // The letter goes with the résumé, so it is on the same paper.
    const sole = soleRegion(paths.root)
    const printed: LetterDraft = sole
      ? { ...current, region: sole === 'eu' ? 'EU' : 'US' }
      : current
    const data = await render(printed)
    if (action === 'export') publish(id, current, previous.version, data, paths)
    return data
  })
}

async function render(current: LetterDraft) {
  const local = desktopPdf({ draft: current })
  if (local) return local
  const { renderLetterPdf } = await import('./pdf.js')
  return renderLetterPdf(current)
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

// Whether the saved revision has its PDF. Pikku's runs know whether one is being made or failed.
export function letterPdfStatus(id: string, paths = jobApplierPaths()) {
  const draft = readDraft(id, paths)
  if (!draft.current?.text.trim()) return 'empty'
  return currentPdf(id, draft, paths) ? 'ready' : 'pending'
}

/** The PDF of the saved letter, once it is made. */
export function finishedLetterPdf(id: string, paths = jobApplierPaths()) {
  const { pdf, region } = currentPdf(id, readDraft(id, paths), paths) ?? {}
  return pdf && region ? { pdf, region } : null
}

export function missingLetterPdf(id: string, paths = jobApplierPaths()) {
  const draft = readDraft(id, paths)
  if (!draft.current?.text.trim() || currentPdf(id, draft, paths)) return
  return { id, version: draft.version }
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
  const data = await render(current)
  return lockedApplication(folder, async () => {
    const latest = readDraft(id, paths)
    if (latest.version !== version || !(await enabled())) return 'skipped' as const
    if (!currentPdf(id, latest, paths)) publish(id, current, version, data, paths)
    return 'ready' as const
  })
}

type Proposal = import('zod').infer<typeof import('./outline.schemas.js').Proposal>
/**
 * Puts a reviewed letter in the editor. An empty page gets it as its text. A text that is there stays
 * as it is, also when it was typed while this was written, with the new letter beside it.
 */
export async function placeLetter(
  db: SingletonServices['kysely'],
  { id, region, source, text, reused, adapted }: Proposal,
  run: string,
  paths = jobApplierPaths(),
) {
  return lockedApplication(applicationFolder(id, paths), async () => {
    const previous = readDraft(id, paths)
    const { current } = previous
    const generated = await generatedLetter(db, id)
    // The step ran before.
    if (current && generated?.run === run) return { text: current.text, version: previous.version }
    // Its own source, so that it shows when the résumé or posting changed meanwhile.
    const draft = { ...sources(id, loadJob(id, paths), region, paths), source, text }
    const own = current?.text.trim() && current.text !== text ? current.text : null
    const placed =
      own === null
        ? { text, version: keepDraft(id, previous, draft, paths) }
        : {
            text: own,
            // For the other résumé, so the letter goes on its paper from now on.
            version:
              current!.region === region
                ? previous.version
                : keepDraft(id, previous, { ...current!, ...draft, text: own }, paths),
          }
    await keepGeneratedLetter(db, id, { run, draft, reused, adapted, open: own !== null })
    return placed
  })
}

/** Keeps the reviewer's findings as the assessment of the letter that says exactly this. */
export function keepLetterFindings(
  { id, text, validation }: Proposal,
  requirements: import('zod').infer<typeof import('./requirement.schemas.js').RequirementQuote>[],
  paths = jobApplierPaths(),
) {
  if (!requirements.length) return
  writeJson(join(applicationFolder(id, paths), 'assessment-letter.json'), {
    jobId: id,
    document: 'letter',
    text,
    criteria: requirements.map((r) => ({
      text: r.text,
      quote: r.quote,
      group: r.importance === 'preferred' ? 'preferred' : 'core',
    })),
    findings: validation.findings,
    pending: false,
    revision: randomUUID(),
  })
}
