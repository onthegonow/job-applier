import { createHash, randomBytes } from 'node:crypto'
import { join } from 'node:path'
import { load } from 'cheerio'
import { z } from 'zod'
import { searchProfile } from './job-search.js'
import type { JobSearch } from './onboarding.schemas.js'
import {
  archivePath,
  jobApplierPaths,
  lockedApplication,
  readJson,
  writeJson,
  writePrivate,
} from './storage.js'

import {
  capturedPostingSchema,
  postingReviewSchema,
  reviewMapSchema,
  jobIdPattern,
  type CapturedPosting,
  type PostingReview,
} from './scout.schemas.js'
export { capturedPostingSchema, postingReviewSchema, reviewMapSchema } from './scout.schemas.js'
export type { CapturedPosting, PostingReview } from './scout.schemas.js'

/** The source of a job that has no address. */
export const addedByPerson = 'Added by you'
const intakeTokenPattern = /^[\w-]{32}$/
const digest = (text: string) => createHash('sha256').update(text).digest('hex')

export type ScoutPaths = ReturnType<typeof jobApplierPaths>

export interface ScoringProfile {
  weights: { fit: number; network: number; priority: number; location: number }
  networkCap: number
  priority: string[]
  markets: Record<string, number>
}

interface ArchiveVersion {
  path: string
  hash: string
  saved: string
}
export interface ScoutJob {
  id: string
  first: string
  last: string
  versions: ArchiveVersion[]
  archivedBatches?: string[]
  company: string
  title: string
  url: string
  review?: PostingReview
  score: number | null
  /** The person described it, so no page was saved. A page saved later takes its place. */
  told?: boolean
  /** Where it is, as its page or the person says it. A review says it better. */
  location?: string
  /** The person asked for a cover letter before any application form was read. */
  coverLetter?: boolean
}
/** A posting from a page, or one the person described, whose address can be empty. */
export type Posting = CapturedPosting & Pick<ScoutJob, 'told' | 'location' | 'coverLetter'>

type JobCatalog = Record<string, ScoutJob>
const allowedTags = new Set(
  'p br h1 h2 h3 h4 h5 h6 ul ol li b strong em i u hr blockquote div span a pre sub sup'.split(' '),
)
const voidTags = new Set(['br', 'hr'])
const ignoredHeaderActions = new Set(['Apply', 'Save', 'Easy Apply', 'Saved'])
const htmlEntities: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#x27;',
}
export const escape = (text: string) => text.replace(/[&<>"']/g, (char) => htmlEntities[char]!)
const visible = (text: string) => text.replace(/[\s\u200b\u00ad]+/g, '')
const archiveCss = `body{font:17px/1.6 system-ui;color:#192c38;background:#f3f6f7;margin:0}
main{max-width:820px;margin:auto;padding:3em 7%;background:white}
a{color:#056461}h1,h2{line-height:1.2}h1{font-size:2em}
small{color:#506371}li{margin-bottom:.55em}p{margin:1em 0}
header{border-bottom:2px solid #198882;padding-bottom:1em}
article{overflow-wrap:anywhere}hr{border:0;border-bottom:1px solid #dae3e5}
@media print{body,main{background:white;padding:0}}`

/**
 * The ID of the posting at an address. A LinkedIn posting keeps LinkedIn's own number. Any other
 * gets a number made from its address, so it is the same every time and the address leads back
 * to the original. It has 15 digits, which a spreadsheet keeps exactly.
 */
export function jobIdFor(url: string): string {
  const address = new URL(url)
  const own =
    /(^|\.)linkedin\.com$/i.test(address.hostname) &&
    /^\/jobs\/view\/(\d+)\/?$/.exec(address.pathname)
  if (own) return own[1]!
  address.hash = ''
  return jobIdFrom(address.href)
}

/** The ID made from what identifies a posting that has no number of its own. */
export function jobIdFrom(identity: string) {
  const number = BigInt('0x' + digest(identity).slice(0, 15)) % 10n ** 14n
  return '9' + number.toString().padStart(14, '0')
}

export function postingId(input: unknown): string {
  const item = capturedPostingSchema.parse(input)
  if (!item.header.includes(item.title)) throw new Error('Check selected job and URL.')
  return jobIdFor(item.url)
}

function postingHeader(item: CapturedPosting) {
  const lines = item.header
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
  const titleIndex = lines.lastIndexOf(item.title)
  if (titleIndex < 1) throw new Error('Check the selected listing and its company.')
  return {
    company: lines[titleIndex - 1]!,
    details: lines.slice(titleIndex + 1).filter((line) => !ignoredHeaderActions.has(line)),
  }
}

function sanitizeDescription(item: CapturedPosting) {
  const $ = load(item.html, {}, false)
  const nodes = $.root().contents().toArray()
  type Node = (typeof nodes)[number]
  const text: string[] = []
  const render = (node: Node): string => {
    if (node.type === 'text') {
      text.push(node.data)
      return escape(node.data)
    }
    if (!('children' in node)) return ''
    const children = node.children.map(render).join('')
    if (!('name' in node) || !allowedTags.has(node.name)) return children
    const name = node.name
    if (voidTags.has(name)) return `<${name}>`
    let attrs = ''
    const href = node.attribs?.href
    if (name === 'a' && href && /^https:\/\//i.test(href))
      attrs = ` href="${escape(href)}" rel="noreferrer"`
    return `<${name}${attrs}>${children}</${name}>`
  }
  const html = nodes.map(render).join('')
  if (visible(text.join('')) !== visible(item.body))
    throw new Error('Rendered posting text differs from its source HTML.')
  return html
}

// Use the legacy digest representation for archived jobs so switching branches
// does not create duplicate versions.
function fingerprint(item: CapturedPosting, company: string, details: string[]) {
  const stable = [company, item.title, ...details.map((line) => line.split(' · ')[0]!)]
    .join(' ')
    .replace(/\s+/g, ' ')
  const links = [...item.html.matchAll(/href="([^"]+)"/g)].map((match) => {
    const href = match[1]!
    const quote = href.includes("'") && !href.includes('"') ? '"' : "'"
    const escaped = href.replace(/[\\\r\n\t"']/g, (char) => {
      if (char === quote || char === '\\') return '\\' + char
      return { '\r': '\\r', '\n': '\\n', '\t': '\\t' }[char] ?? char
    })
    return quote + escaped + quote
  })
  return digest(`${stable}\n${item.body.trim()}\n[${links.join(', ')}]`)
}

function page(title: string, content: string) {
  return `<!doctype html><html lang="en"><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<title>${escape(title)}</title><style>${archiveCss}</style><main>${content}</main></html>`
}

function savedAt(now: Date) {
  const minutesEast = -now.getTimezoneOffset()
  const date = new Date(now.getTime() + minutesEast * 60_000).toISOString().slice(0, -1)
  const n = Math.abs(minutesEast)
  const offset = [Math.floor(n / 60), n % 60].map((part) => String(part).padStart(2, '0')).join(':')
  return date + (minutesEast < 0 ? '-' : '+') + offset
}

function archiveHtml(
  item: CapturedPosting,
  id: string,
  company: string,
  details: string[],
  saved: string,
  safeHtml: string,
) {
  const original = Buffer.from(item.html).toString('base64')
  const link = item.url
    ? `\n&ensp; <a href="${escape(item.url)}" rel="noreferrer">Original posting</a>`
    : ''
  return page(
    `${company} — ${item.title}`,
    `<header><small>${escape(item.url ? new URL(item.url).hostname : addedByPerson)} &nbsp; / &nbsp; ${id}</small>
<h1>${escape(item.title)}</h1><h2>${escape(company)}</h2>
<p>${details.map(escape).join('<br>')}</p><small>Saved ${escape(saved)}${link}</small></header>
<article>${safeHtml}</article>
<template id="original-description-base64">${original}</template>`,
  )
}

export function rankOpportunity(review: PostingReview, profile: ScoringProfile) {
  const validated = postingReviewSchema.parse(review)
  if (validated.mutual != null && !validated.contact?.trim())
    throw new Error('Mutual count requires a hiring contact.')
  if (validated.tags.includes('Series A') && !validated.fundingEvidence)
    throw new Error('Series A requires evidence.')
  if (!Object.hasOwn(profile.markets, validated.market))
    throw new Error('Use an exact market label from the profile.')
  if (!Number.isInteger(profile.networkCap) || profile.networkCap < 1)
    throw new Error('Set a positive network cap.')
  const { weights } = profile
  const priority = validated.tags.some((tag) => profile.priority.includes(tag))
  const score =
    (weights.fit * validated.fit) / 5 +
    (weights.network * Math.min(validated.direct ?? 0, profile.networkCap)) / profile.networkCap +
    weights.priority * Number(priority) +
    weights.location * profile.markets[validated.market]!
  return Math.round(score * 10) / 10
}

function validateBatch(input: unknown) {
  const items = z.array(capturedPostingSchema).min(1).max(100).parse(input)
  const byId = new Map<string, CapturedPosting>()
  for (const item of items) {
    const id = postingId(item)
    if (byId.has(id)) throw new Error('The same posting is in this capture batch twice.')
    byId.set(id, item)
  }
  return byId
}

/** The person's own weights if they keep any in `profile.json`, or the ones their search gives. */
export function readScoringProfile(
  paths = jobApplierPaths(),
  search: JobSearch | null = null,
): ScoringProfile {
  const own = readJson<ScoringProfile | null>(join(paths.local, 'profile.json'), null)
  if (own) return own
  if (!search) throw new Error('Save the job search first: the role types and locations.')
  return searchProfile(search)
}

export function refreshOpportunities(
  items: unknown,
  reviews: unknown = {},
  paths = jobApplierPaths(),
  now = new Date(),
  batchId?: string,
  search: JobSearch | null = null,
): ScoutJob[] {
  return savePostings(validateBatch(items), reviews, paths, now, batchId, search)
}

/** Keeps checked postings by their job ID. Call it while holding the lock of the folder. */
export function savePostings(
  batch: Map<string, Posting>,
  reviews: unknown = {},
  paths = jobApplierPaths(),
  now = new Date(),
  batchId?: string,
  search: JobSearch | null = null,
): ScoutJob[] {
  const assessment = reviewMapSchema.parse(reviews)
  // Only a review is scored, so a new install can save postings before it has a profile.
  let profile: ScoringProfile | undefined
  const score = (review: PostingReview) =>
    rankOpportunity(review, (profile ??= readScoringProfile(paths, search)))
  // The person may have changed their locations since a posting was reviewed.
  // An old review can lack what is asked for today. Then its score stays and it stops no other job.
  const rescore = (review: PostingReview, before: number | null) => {
    const now = (profile ??= readScoringProfile(paths, search))
    try {
      return rankOpportunity(review, { ...now, markets: { [review.market]: 0, ...now.markets } })
    } catch {
      return before
    }
  }
  for (const [id, review] of Object.entries(assessment)) {
    const item = batch.get(id)
    if (!item) throw new Error('Reviews must refer to this capture batch.')
    if (review.tags.includes('Series A')) {
      const evidence = review.fundingEvidence
      if (!evidence || !/series a/i.test(evidence) || !item.body.includes(evidence)) {
        throw new Error('Use exact Series A wording from the listing.')
      }
    }
    score(review)
  }

  const pathsToWrite = new Map<string, string>()
  const database = join(paths.opportunities, 'jobs.json')
  const rows = readJson<JobCatalog>(database, {})
  const saved = savedAt(now)
  for (const [id, item] of batch.entries()) {
    // The receipt commits in the same manifest as the version. An older
    // workflow retry cannot make its capture current after a newer run.
    if (batchId && rows[id]?.archivedBatches?.includes(batchId)) continue
    const safeHtml = sanitizeDescription(item)
    const { company, details } = postingHeader(item)
    const hash = fingerprint(item, company, details)
    const row = (rows[id] ??= {
      id,
      company,
      title: item.title,
      url: item.url,
      first: saved.slice(0, 10),
      last: saved.slice(0, 10),
      score: null,
      versions: [],
    })
    if (row.versions.at(-1)?.hash !== hash) {
      // A retry after interruption writes the same version path until the
      // manifest commits it. A later reappearance gets a new version.
      const relativePath = `archive/${id}/${String(row.versions.length + 1).padStart(4, '0')}-${hash}.html`
      pathsToWrite.set(
        join(paths.opportunities, relativePath),
        archiveHtml(item, id, company, details, saved, safeHtml),
      )
      row.versions.push({ path: relativePath, hash, saved })
      row.company = company
      row.title = item.title
      row.url = item.url || row.url
      delete row.review
    }
    if (item.told) {
      row.told = true
      row.url = item.url || row.url
      if (item.location) row.location = item.location
      if (item.coverLetter) row.coverLetter = true
    } else {
      delete row.told
      // A captured header has the place first after the title, such as "Berlin, Germany · 2 days ago".
      const place = details[0]?.split(' · ')[0]!.trim()
      if (place) row.location = place
    }
    if (batchId) (row.archivedBatches ??= []).push(batchId)
    row.last = saved.slice(0, 10)
    if (assessment[id]) row.review = assessment[id]
  }

  for (const row of Object.values(rows)) {
    row.score = row.review && row.review.track !== false ? rescore(row.review, row.score) : null
    for (const version of row.versions) {
      const path = resolveArchive(row.id, version.path, paths)
      if (!pathsToWrite.has(path)) archivePath(row.id, { ...row, versions: [version] }, paths)
    }
  }

  const ordered = Object.values(rows).sort(
    (a, b) =>
      (b.score ?? 0) - (a.score ?? 0) ||
      (b.review?.direct ?? 0) - (a.review?.direct ?? 0) ||
      a.company.localeCompare(b.company) ||
      a.id.localeCompare(b.id),
  )

  const index = ordered
    .map((row) => {
      const links = [...row.versions]
        .reverse()
        .map(
          (version) =>
            `<a href="${escape(version.path)}">${escape(version.saved.slice(0, 19).replace('T', ' '))}</a>`,
        )
        .join(' &nbsp; ')
      return `<h3>${escape(row.company)} — ${escape(row.title)}</h3>${links}<hr>`
    })
    .join('')
  for (const [path, content] of pathsToWrite) writePrivate(path, content)
  writeJson(database, Object.fromEntries(ordered.map((row) => [row.id, row])))
  writePrivate(
    join(paths.opportunities, 'index.html'),
    page(
      'Job archive',
      '<header><h1>Job archive</h1>All reviewed postings, newest version first within each job.</header>' +
        index,
    ),
  )
  return ordered
}

function resolveArchive(id: string, relativePath: string, paths: ScoutPaths) {
  if (
    !jobIdPattern.test(id) ||
    !relativePath.startsWith(`archive/${id}/`) ||
    !/^[\w-]+\.html$/.test(relativePath.split('/').at(-1) ?? '') ||
    relativePath.split('/').length !== 3
  ) {
    throw new Error('Invalid archived posting path.')
  }
  return join(paths.opportunities, relativePath)
}

export async function archiveOpportunity(item: unknown, paths = jobApplierPaths()) {
  const id = postingId(item)
  await lockedApplication(paths.opportunities, () => refreshOpportunities([item], {}, paths))
  return { jobId: id }
}

export function listScoutJobs(paths = jobApplierPaths()) {
  const catalog = readJson<JobCatalog>(join(paths.opportunities, 'jobs.json'), {})
  return Object.values(catalog).sort(
    (a, b) =>
      (b.score ?? 0) - (a.score ?? 0) ||
      (b.review?.direct ?? 0) - (a.review?.direct ?? 0) ||
      a.company.localeCompare(b.company) ||
      a.id.localeCompare(b.id),
  )
}

export function newIntake(ownerId: string, paths = jobApplierPaths(), now = Date.now()) {
  const token = randomBytes(24).toString('base64url')
  const batchId = digest(token).slice(0, 32)
  const expiresAt = now + 5 * 60_000
  writeJson(join(paths.local, 'inbox', 'intakes', batchId + '.json'), { expiresAt, ownerId })
  return { batchId, expiresAt, path: `/api/scout/intake/${token}` }
}

function intakeForToken(token: string, paths: ScoutPaths, now: number) {
  if (!intakeTokenPattern.test(token)) throw new Error('Invalid or expired intake link.')
  const batchId = digest(token).slice(0, 32)
  const metadata = readJson<{ expiresAt?: number; ownerId?: string }>(
    join(paths.local, 'inbox', 'intakes', batchId + '.json'),
    {},
  )
  if (!metadata.expiresAt || now >= metadata.expiresAt || !metadata.ownerId)
    throw new Error('Invalid or expired intake link.')
  return {
    batchId,
    ownerId: metadata.ownerId,
    saved: readJson<unknown>(join(paths.local, 'inbox', batchId + '.json'), null) !== null,
  }
}

export function getIntake(token: string, paths = jobApplierPaths(), now = Date.now()) {
  return intakeForToken(token, paths, now)
}

export async function receiveIntake(
  token: string,
  input: unknown,
  paths = jobApplierPaths(),
  now = Date.now(),
) {
  const receipt = intakeForToken(token, paths, now)
  return lockedApplication(join(paths.local, 'inbox', 'intakes'), () => {
    if (intakeForToken(token, paths, now).saved)
      throw new Error('This intake has already received a batch.')
    const batch = validateBatch(input)
    for (const item of batch.values()) {
      postingHeader(item)
      sanitizeDescription(item)
    }
    const items = [...batch.values()]
    if (Buffer.byteLength(JSON.stringify(items)) > 8_000_000)
      throw new Error('Capture batch exceeds 8 MB.')
    writeJson(join(paths.local, 'inbox', receipt.batchId + '.json'), items)
    return { ...receipt, saved: true, count: batch.size }
  })
}

export function readIntake(batchId: string, paths = jobApplierPaths()) {
  if (!/^[a-f0-9]{16,32}$/.test(batchId)) throw new Error('Invalid intake batch ID.')
  return [
    ...validateBatch(readJson<unknown>(join(paths.local, 'inbox', batchId + '.json'))).values(),
  ]
}

export async function archiveIntake(
  batchId: string,
  paths = jobApplierPaths(),
  search: JobSearch | null = null,
) {
  const items = readIntake(batchId, paths)
  await lockedApplication(paths.opportunities, () =>
    refreshOpportunities(items, {}, paths, new Date(), batchId, search),
  )
  return { jobIds: items.map(postingId) }
}

export async function reviewArchivedBatch(
  batchId: string,
  reviews: Record<string, PostingReview>,
  paths = jobApplierPaths(),
  search: JobSearch | null = null,
) {
  const items = readIntake(batchId, paths)
  return lockedApplication(paths.opportunities, () => {
    const current = new Map(listScoutJobs(paths).map((job) => [job.id, job]))
    for (const item of items) {
      const row = current.get(postingId(item))
      const { company, details } = postingHeader(item)
      if (row?.versions.at(-1)?.hash !== fingerprint(item, company, details)) {
        throw new Error('Archive this batch and review the current posting before scoring.')
      }
    }
    refreshOpportunities(items, reviews, paths, new Date(), undefined, search)
    return { reviewedIds: Object.keys(reviews) }
  })
}
