import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { load } from 'cheerio'
import { assembleResume } from './resumes.js'
import {
  pathExists,
  desktopLetter,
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

const genericTerms = new Set([
  'ai',
  'product manager',
  'product management',
  'technical',
  'automation',
  'data',
  'enterprise',
  'platform',
])

function ranked<T extends Searchable>(items: T[], description: string, title: string): T[] {
  return items
    .map((item) => {
      const score = item.keywords.reduce((total, word) => {
        const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
        const pattern = new RegExp('(?<!\\w)' + escaped + '(?:s|ics|ic|ceuticals?)?\\b', 'i')
        return (
          total +
          (genericTerms.has(word.toLowerCase()) ? 0.1 : 1) *
            (3 * Number(pattern.test(title)) + Number(pattern.test(description)))
        )
      }, 0)
      return { item, score }
    })
    .sort((a, b) => b.score - a.score)
    .map((row) => row.item)
}

function compose(
  job: JobRecord,
  description: string,
  cv: string,
  profile: LetterProfile,
  name: string,
  brief: Brief,
): string {
  const supported = (item: Example) =>
    (item.requires ?? []).every((anchor) => cv.toLowerCase().includes(anchor.toLowerCase()))
  const stories = profile.stories.filter(supported)
  if (!stories.length || !profile.facts.length) {
    throw new Error('Review the résumé evidence and LinkedIn notes in the local letter profile.')
  }
  const first =
    stories.find((story) => brief.focus && story.keywords.includes(brief.focus)) ??
    ranked(stories, description, job.title)[0]
  const facts = ranked(profile.facts, description, job.title)
  const overlaps = (item: Example) =>
    (first.requires ?? []).some((word) => /^[A-Z]/.test(word) && item.text.includes(word)) ||
    (first.text.includes('first revenue') && item.text.includes('revenue'))
  const fact = facts.find((item) => !overlaps(item)) ?? facts[0]
  const leadership = /head of|director|vp |manage .*product managers|coach .*pm/i.test(
    job.title + ' ' + description,
  )
  const extra = leadership ? profile.management : profile.technical
  const paragraphs = [
    `Dear ${job.company} team,`,
    brief.opening ||
      `I’m applying for the ${job.title} role at ${job.company} because I want to keep working on ${first.topic}.`,
    first.text,
    fact.text,
  ]
  if (supported(extra) && !overlaps(extra)) paragraphs.push(extra.text)
  paragraphs.push(
    `${brief.question || first.question} I’d welcome the chance to discuss that with your team.`,
    'Best regards,\n' + name,
  )
  return paragraphs.join('\n\n')
}

function localDate(): string {
  const date = new Date()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${date.getFullYear()}-${month}-${day}`
}

function sources(id: string, job: JobRecord, region: Region, paths: JobApplierPaths): LetterDraft {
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
  const cv = load(release.html)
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
  return {
    region,
    source: fingerprint(inputs, true),
    checked: profile.checked,
    contact: { name, email, website },
    company: job.company,
    title: job.title,
    saved: version.saved.slice(0, 10),
    text: compose(job, description, text(cv, 'body'), profile, name, brief),
    date: localDate(),
  }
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
    drafted: pathExists(draftFile),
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
    const record = readJson<LetterExport>(join(folder, 'letter-export.json'))
    const draft = readPrivate(join(folder, 'cover-letter.json')).toString('utf8')
    const pdf = realPath(record.pdf)
    if (
      record.region !== region ||
      record.version !== digest(draft) ||
      record.source !== sources(id, loadJob(id, paths), region, paths).source ||
      !within(pdf, realPath(join(paths.applier, id))) ||
      digest(readPrivate(pdf)) !== record.sha256
    ) {
      throw new Error('Letter changed. Preview and export it again before attaching.')
    }
    return { ...record, pdf }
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

function readDraft(id: string, paths: JobApplierPaths) {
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
  if (action === 'generate') next = base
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
    if (payload.text !== current.text) next = { ...current, text: payload.text }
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
    if (!current) throw new Error('Open the draft before previewing it.')
    if (payload.region && payload.region !== current.region)
      throw new Error('Generate a new draft to change its region.')
    if (
      action === 'export' &&
      current.source !== sources(id, loadJob(id, paths), current.region, paths).source
    ) {
      throw new Error('Sources changed. Review and refresh the draft before export.')
    }
    const local = desktopLetter(current, action === 'preview')
    let data: Buffer
    if (local) {
      data = await local
      if (action === 'preview') return data
    } else {
      const { renderLetterPdf, previewLetterPdf } = await import('./pdf.js')
      data = await renderLetterPdf(current)
      if (action === 'preview') return previewLetterPdf(data)
    }

    const name = current.contact.name.trim().replace(/\s+/g, '-')
    if (!name || /[/\\\0]/.test(name)) throw new Error('Invalid name.')
    const path = join(paths.applier, id, 'output/pdf', name + '-Cover-Letter.pdf')
    writePrivate(path, data)
    const record: LetterExport = {
      pdf: path,
      sha256: digest(data),
      version: previous.version,
      region: current.region,
      source: current.source,
    }
    writeJson(join(folder, 'letter-export.json'), record)
    return data
  })
}
