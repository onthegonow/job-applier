// Where and when the person approved each line: every export, every application and every accepted or
// written line, with the version of the document it stood in. None is ever overwritten or limited.
// The texts themselves are in the app's history of the document, and in what was submitted.
import { join } from 'node:path'
import { load, type CheerioAPI } from 'cheerio'
import type { z } from 'zod'
import { NotFoundError } from '#pikku/error'
import { editorSnapshot, hasCopy, renderDraft, withBullets } from '../job-applier/drafts.js'
import { readDraft } from '../job-applier/letters.js'
import {
  applicationFolder,
  digest,
  jobApplierPaths,
  listFolder,
  readJson,
} from '../job-applier/storage.js'
import { postingSnapshot } from '../job-applier/requirements.js'
import { trackedJobs } from '../job-applier/tracked-jobs.js'
import { SubmissionSnapshot } from '../job-applier/tracker.schemas.js'
import type { ApprovedLineView, LineUse } from './learning.schemas.js'
import { sectionsOf, type Db, type Section } from './learning-store.js'
import { oneLine, sentenceKey, sentencesOf } from './letter-lines.js'
import { messageAbout } from './approved-messages.js'
import { removedMatches } from './removed-matches.js'

export type DocumentName = 'resume' | 'letter'
/** What a line stands in. A message is whole, and stands in nothing. */
export type LineKind = DocumentName | 'message'
const kindOf = (section: string): LineKind =>
  section === 'sentence' ? 'letter' : section === 'message' ? 'message' : 'resume'
/** The sections of one kind. A résumé has every section that is no sentence and no message. */
export const sectionsOfKind = (kind: LineKind) =>
  kind === 'resume'
    ? ({ is: 'not in', sections: ['sentence', 'message'] } as const)
    : ({ is: 'in', sections: [kind === 'letter' ? 'sentence' : 'message'] } as const)
type Region = 'us' | 'eu'
type Paths = ReturnType<typeof jobApplierPaths>
type Place = { jobId: string; document: DocumentName; region: Region }
export type How = z.infer<typeof LineUse>['approvals'][number]['how']
export type Line = {
  field: string
  section: Section | 'sentence' | 'message'
  place: string
  text: string
}

export const recordExport = (db: Db, place: Place, version: string) =>
  db
    .insertInto('jobApplierDocumentExports')
    .values({ ...place, version, exportedMs: Date.now() })
    .onConflict((c) => c.doNothing())
    .execute()

/** The exports of a job, the oldest first. */
export const exportsOf = (db: Db, jobId: string) =>
  db
    .selectFrom('jobApplierDocumentExports')
    .select(['document', 'region', 'version', 'exportedMs'])
    .where('jobId', '=', jobId)
    .orderBy('exportedMs')
    .orderBy('document')
    .orderBy('region')
    .execute()

/** A document as it was saved: a résumé as a page, a letter as text, with its lines. */
type Saved = { version: string; content: string; lines: Line[] }
const savedLetter = (version: string, content: string): Saved => ({
  ...{ version, content },
  lines: documentLines('letter', content),
})
function savedResume(version: string, template: string, fields: Record<string, string>): Saved {
  const content = renderDraft(template, fields)
  return { version, content, lines: finished(linesOf(template, fields)) }
}

/** What a document says now. Null without one. */
export function currentDocument({ jobId, document, region }: Place, paths: Paths) {
  if (document === 'letter') {
    const { current, version } = readDraft(jobId, paths)
    return current?.text.trim() ? savedLetter(version, current.text) : null
  }
  const { template, fields, raw } = editorSnapshot(region, paths.root, jobId)
  return savedResume(digest(raw), template, fields)
}

/** The same for a version that was saved once. Each save leaves the one before it in the history. */
export function documentVersion(place: Place, version: string, paths: Paths) {
  const now = currentDocument(place, paths)
  if (now?.version === version) return now
  const { jobId, document, region } = place
  const letter = document === 'letter'
  if (!letter && !hasCopy(paths.root, region, jobId)) return null
  const copy = letter ? null : editorSnapshot(region, paths.root, jobId)
  const folder = copy
    ? join(copy.folder, 'history')
    : join(applicationFolder(jobId, paths), 'letter-history')
  const name = listFolder(folder).find((each) => each.endsWith(`-${version.slice(0, 12)}.json`))
  if (!name) return null
  const path = join(folder, name)
  return copy
    ? savedResume(version, copy.template, readJson(path))
    : savedLetter(version, readJson<{ text: string }>(path).text)
}

/** The letters of a job that the person exported, the oldest first. Before that, nobody approved one. */
export const exportedLetters = async (db: Db, jobId: string, paths: Paths) =>
  (await exportsOf(db, jobId)).flatMap(({ document, region, version, exportedMs: at }) => {
    const text =
      document === 'letter'
        ? documentVersion({ jobId, document, region }, version, paths)?.content
        : null
    return text ? [{ region, text, at }] : []
  })

/** What went out with an application. Null when the app has no copy of it. */
export async function sentDocuments(db: Db, jobId: string) {
  const row = await db
    .selectFrom('jobApplierSubmissions')
    .select(['submittedAt', 'snapshotJson'])
    .where('jobId', '=', jobId)
    .executeTakeFirst()
  if (!row) return null
  const { region, resume, letter } = SubmissionSnapshot.parse(JSON.parse(row.snapshotJson))
  return { at: Date.parse(row.submittedAt) || 0, region, resume, letter }
}

/** The headline, summary and bullets of a résumé, and the employer and role each bullet is under. */
function pageLines($: CheerioAPI, template: string, textOf: (field: string) => string) {
  const sectionOf = sectionsOf(template)
  return $('.page [data-field]')
    .toArray()
    .flatMap((node): Line[] => {
      const field = $(node).attr('data-field')!
      const section = sectionOf(field)
      const text = oneLine(textOf(field))
      if (!section || !text) return []
      const heading = $(node)
        .closest('article')
        .find('[data-field]')
        .toArray()
        .filter((each) => !$(each).closest('li,p').length)
        .map((each) => oneLine(textOf($(each).attr('data-field')!)))
        .filter(Boolean)
      return [{ field, section, text, place: section === 'bullet' ? heading.join(' · ') : '' }]
    })
}

export const linesOf = (template: string, fields: Record<string, string>) =>
  pageLines(load(withBullets(template, fields)), template, (field) => fields[field] ?? '')

/** One with an open prompt is not finished. */
const finished = (lines: Line[]) => lines.filter(({ text }) => !/\[\[|\]\]/.test(text))
/** Every line that could be approved in a letter, or in a résumé as a page. */
export function documentLines(document: DocumentName, content: string): Line[] {
  let lines: Line[]
  if (document === 'letter')
    lines = sentencesOf(content)
      .map(oneLine)
      .map((text) => ({ field: sentenceKey(text), section: 'sentence', place: '', text }))
  else {
    const $ = load(content)
    lines = pageLines($, content, (field) => $(`[data-field="${field}"]`).text())
  }
  return finished(lines)
}

type Use = z.infer<typeof LineUse>
/** The newest first. An unknown time comes last. */
const newest = (use: Use) => Math.max(...use.approvals.map(({ atMs }) => atMs ?? 0))

/**
 * Where each wording was approved, one use for each job, the newest first. The uses of a wording
 * that was adapted from it, or that it was adapted from, follow with what they say. A message has
 * one use for each person it went to, and may belong to no job of the tracker.
 */
export async function lineUses(db: Db, kind: LineKind) {
  const { is, sections } = sectionsOfKind(kind)
  const approvals = db
    .selectFrom('jobApplierApprovedLines as l')
    .innerJoin('jobApplierLineApprovals as a', 'a.lineId', 'l.lineId')
    .select(['l.lineId', 'l.jobId', 'l.region', 'l.text', 'l.adaptedFrom', 'l.field'])
    .select(['a.approvalId', 'a.how', 'a.atMs'])
    .where('l.section', is, sections)
    .orderBy('a.atMs', 'desc')
    .orderBy('a.approvalId', 'desc')
  const rows =
    kind === 'message'
      ? (
          await approvals
            .innerJoin('jobApplierApprovedMessages as m', 'm.lineId', 'l.lineId')
            .select(['m.personName', 'm.jobTitle', 'm.company'])
            .execute()
        ).map(({ personName, jobTitle, company, ...row }) => ({
          ...row,
          use: row.jobId + ' ' + row.field,
          name: [personName, [jobTitle, company].filter(Boolean).join(', ')].join(' · '),
        }))
      : (
          await approvals
            .innerJoin(trackedJobs(db).as('j'), 'j.jobId', 'l.jobId')
            .select(['j.title', 'j.company'])
            .execute()
        ).map(({ title, company, ...row }) => ({
          ...row,
          use: row.jobId,
          name: `${title}, ${company}`,
        }))
  const known = new Set(rows.flatMap(({ lineId, how }) => (how === 'earlier' ? [] : [lineId])))
  const byText = new Map<string, Map<string, Use>>()
  const near = new Map<string, Set<string>>()
  const link = (one: string, other: string) =>
    near.set(one, (near.get(one) ?? new Set()).add(other))
  for (const { lineId, text, adaptedFrom, ...row } of rows) {
    if (adaptedFrom && adaptedFrom !== text) {
      link(text, adaptedFrom)
      link(adaptedFrom, text)
    }
    // How is known by now.
    if (row.how === 'earlier' && known.has(lineId)) continue
    const uses = byText.get(text) ?? new Map<string, Use>()
    const use: Use = uses.get(row.use) ?? {
      job: { id: row.jobId, name: row.name },
      ...{ region: row.region, approvals: [], adapted: null },
    }
    // The same application by another field of the same text is the same approval.
    if (!use.approvals.some(({ how, atMs }) => how === row.how && atMs === (row.atMs || null)))
      use.approvals.push({ id: row.approvalId, how: row.how, atMs: row.atMs || null })
    byText.set(text, uses.set(row.use, use))
  }
  const own = (text: string) =>
    [...(byText.get(text)?.values() ?? [])].sort((a, b) => newest(b) - newest(a))
  return (text: string): Use[] => {
    const seen = new Set([text])
    for (const each of seen) for (const other of near.get(each) ?? []) seen.add(other)
    const adapted = [...seen]
      .slice(1)
      .flatMap((other) => own(other).map((use) => ({ ...use, adapted: other })))
    return [...own(text), ...adapted.sort((a, b) => newest(b) - newest(a))]
  }
}

/** A saved résumé as text, each line of its page in order. */
export function resumeText({ content }: Pick<Saved, 'content'>) {
  const $ = load(content)
  return $('.page [data-field]')
    .toArray()
    .map((node) => oneLine($(node).text()))
    .filter(Boolean)
    .join('\n')
}

/** What stands around a line: the paragraph of a letter, or the part of the résumé it is in. */
export function surroundings({ content, lines }: Pick<Saved, 'content' | 'lines'>, text: string) {
  const line = lines.find((each) => each.text === text)
  if (!line) return ''
  if (line.section === 'sentence')
    return (
      content
        .split(/\n\s*\n/u)
        .find((part) => oneLine(part).includes(text))
        ?.trim() ?? ''
    )
  const same = lines.filter(
    ({ section, place }) => section === line.section && place === line.place,
  )
  return [line.place, ...same.map((each) => each.text)].filter(Boolean).join('\n')
}

/** One approval as it is stored, with the text of the document it was given in. */
export async function approvedDocument(db: Db, approvalId: number, paths = jobApplierPaths()) {
  const row = await db
    .selectFrom('jobApplierLineApprovals as a')
    .innerJoin('jobApplierApprovedLines as l', 'l.lineId', 'a.lineId')
    .selectAll('l')
    .select(['a.how', 'a.atMs', 'a.version'])
    .where('a.approvalId', '=', approvalId)
    .executeTakeFirst()
  if (!row) return null
  const document = kindOf(row.section)
  const { jobId, region, version, field, place, text } = row
  // A message is all there is of it.
  if (document === 'message')
    return {
      ...{ ...row, document },
      saved: { content: text, lines: [{ field, section: 'message' as const, place, text }] },
    }
  const sent = !version && row.how === 'submitted' ? await sentDocuments(db, jobId) : null
  const saved = version
    ? documentVersion({ jobId, document, region }, version, paths)
    : sent && { content: sent[document], lines: documentLines(document, sent[document]) }
  return { ...row, document, saved }
}

/** A line where it was approved: what stood around it, what it showed there and that job's posting. */
export async function approvedLineView(
  db: Db,
  { approvalId, whole }: { approvalId: number; whole?: boolean },
  paths = jobApplierPaths(),
): Promise<z.infer<typeof ApprovedLineView>> {
  const row = await approvedDocument(db, approvalId, paths)
  if (!row) throw new NotFoundError('This approval is not recorded.')
  const { document, region, text, place, saved, how, field } = row
  const [uses, matches, removed] = await Promise.all([
    lineUses(db, document),
    db
      .selectFrom('jobApplierApprovedMatches')
      .select(['requirementId', 'requirement', 'status'])
      .where('lineId', '=', row.lineId)
      .execute(),
    removedMatches(db),
  ])
  const all = uses(text)
  const job = all.find((use) => !use.adapted && use.job.id === row.jobId)?.job
  let posting: string | null = null
  try {
    if (row.jobId) posting = postingSnapshot(row.jobId, paths).text
  } catch {
    // The posting was not saved, or its file is gone.
  }
  // One message can have gone to two people for the same job.
  const person = all.find(({ approvals }) => approvals.some(({ id }) => id === approvalId))?.job
  return {
    ...{ document, region, text, place, field, how, uses: all, posting },
    job: person ?? job ?? { id: row.jobId, name: row.jobId },
    ...(document === 'message' && { message: await messageAbout(db, row.lineId) }),
    atMs: row.atMs || null,
    around: saved && (surroundings(saved, text) || null),
    requirements: matches
      .filter((m) => !removed([text], { id: m.requirementId, text: m.requirement }))
      .map(({ requirement, status }) => ({ text: requirement, status })),
    ...(whole && { content: saved?.content ?? null }),
  }
}
