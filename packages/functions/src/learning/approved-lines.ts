// The résumé lines and letter sentences the person approved, with the requirements each one meets, so
// that the next document uses their wording before anything new is written. A line is approved when
// the person accepted it, wrote it, or left it in a document that they completed or exported.
import { load } from 'cheerio'
import type { z } from 'zod'
import type { SingletonServices } from '../application-types.js'
import { assessment, criterionOf, readReview } from '../job-applier/assessment.js'
import type { Criterion } from '../job-applier/assessment.schemas.js'
import { words } from '../job-applier/document-evidence.js'
import {
  editorSnapshot,
  hasCopy,
  hasEditor,
  jobFolder,
  jobRegion,
  withBullets,
} from '../job-applier/drafts.js'
import { readDraft } from '../job-applier/letters.js'
import { MissingPostingError, PostingArchiveError } from '../job-applier/missing-posting.js'
import type { ApprovedLine, DocumentContext } from '../job-applier/outline.schemas.js'
import { editorRequirements, requirementId } from '../job-applier/requirements.js'
import { digest, jobApplierPaths, loadJob } from '../job-applier/storage.js'
import { submitted } from '../job-applier/submission.js'
import { JobState } from '../job-applier/tracker.schemas.js'
import { trackedJobs } from '../job-applier/tracked-jobs.js'
import {
  acceptedText,
  idsOf,
  mainResume,
  sectionsOf,
  suggestionsFor,
  type Db,
} from './learning-store.js'
import type { LineMark } from './learning.schemas.js'
import {
  aboutEmployer,
  oneLine,
  reworded,
  savedLetter,
  sentenceKey,
  sentencesOf,
} from './letter-lines.js'
import { removedMatches } from './removed-matches.js'
import { requirementLinks } from './requirement-relations.js'
import { headingNames } from './rule-check.js'

/** The run that keeps a job's lines. It waits until the person has stopped editing. */
export const linesWork = (jobId: string) => ({ workflow: 'keepApprovedLines', key: jobId })
/** After ten minutes of edits without a pause it stops. The next edit starts another run. */
export const editingRounds = Array.from({ length: 20 }, (_, i) => i + 1)

type Services = Pick<SingletonServices, 'kysely' | 'catalogSheets'>
type Paths = ReturnType<typeof jobApplierPaths>
type Region = 'us' | 'eu'
/** What the person exported: one side of the résumé, or the letter. */
type Exported = Region | 'letter'
type Match = {
  requirementId: string
  requirement: string
  importance: 'core' | 'preferred'
  status: 'covered' | 'partial'
}
const regions = ['us', 'eu'] as const
const documents = ['us', 'eu', 'us-main', 'eu-main', 'eu-enterprise', 'letter'] as const

/** The headline, summary and bullets of a résumé, and the employer and role each bullet is under. */
export function linesOf(template: string, fields: Record<string, string>) {
  const $ = load(withBullets(template, fields))
  const sectionOf = sectionsOf(template)
  return $('.page [data-field]')
    .toArray()
    .flatMap((node) => {
      const field = $(node).attr('data-field')!
      const section = sectionOf(field)
      const text = oneLine(fields[field] ?? '')
      if (!section || !text) return []
      const heading = $(node)
        .closest('article')
        .find('[data-field]')
        .toArray()
        .filter((each) => !$(each).closest('li,p').length)
        .map((each) => oneLine(fields[$(each).attr('data-field')!] ?? ''))
        .filter(Boolean)
      return { field, section, text, place: section === 'bullet' ? heading.join(' · ') : '' }
    })
}

/** The first two parts of a heading, which name the role and the employer, and its years. */
function headingStart(place: string) {
  const parts = place.split('·').map((part) => part.replace(/^[\s—–-]+|\s+$/gu, '').toLowerCase())
  const [one, two] = parts.filter(Boolean)
  const years = place.match(/\b(?:19|20)\d{2}\b/gu)
  return two && years ? [one, two, ...years].join('·') : undefined
}
/**
 * Whether two places are the same employer and role. What a heading says about the employer after
 * that can be worded for each job. One main résumé may say more than another, such
 * as the city, but a single shared name, which could be just the title, is not enough for that.
 */
export function samePlace(a: string, b: string) {
  const start = headingStart(a)
  if (start && start === headingStart(b)) return true
  const [few, many] = [headingNames(a), headingNames(b)].sort((x, y) => x.size - y.size)
  if (!few.size || (few.size < many.size && few.size < 2)) return false
  return [...few].every((name) => many.has(name))
}

/** Another one after each decision, edit, mark or check of this job's résumé and letter. */
export async function lineMark(
  db: Db,
  jobId: string,
  paths = jobApplierPaths(),
): Promise<z.infer<typeof LineMark>> {
  const last = await db
    .selectFrom('jobApplierLearningEvents')
    .select((e) => e.fn.max('eventId').as('id'))
    .where('jobId', '=', jobId)
    .executeTakeFirst()
  const checks = documents.map((document) => {
    const { review, citations } = readReview({ jobId, document }, paths)
    return [review && [review.revision, review.pending], citations]
  })
  const letter = await savedLetter(db, jobId, paths)
  const done = letter && (await finishedAt(db, jobId, 'letter')) !== undefined
  return { mark: digest(JSON.stringify([last?.id ?? 0, checks, letter, done])) }
}

/** The requirements of the job by their text, as its checks name them. */
export async function requirementsOf(
  catalogSheets: Services['catalogSheets'],
  jobId: string,
  paths: Paths,
) {
  try {
    return (await editorRequirements(catalogSheets, jobId, paths)).requirements
  } catch (error) {
    // Without a saved posting there are none. The job's checks still name theirs.
    if (error instanceof MissingPostingError || error instanceof PostingArchiveError) return []
    throw error
  }
}
type Requirements = Awaited<ReturnType<typeof requirementsOf>>
type Removed = Awaited<ReturnType<typeof removedMatches>>

/** What the last check says this line shows. Undefined when no check has read it as it is. */
function checked(
  jobId: string,
  about: Region | 'letter',
  text: string,
  requirements: Requirements,
  paths: Paths,
): Match[] | undefined {
  const line = words(text)
  // The page's text and the saved one differ in spaces and capitals only.
  const says = (quote: string) => {
    const said = words(quote)
    return !!said && (line.includes(said) || said.includes(line))
  }
  const match = (
    c: Pick<z.infer<typeof Criterion>, 'text' | 'group'>,
    status: Match['status'],
  ) => ({
    requirementId: requirements.find((r) => r.text === c.text)?.id ?? requirementId(c.text),
    ...{ requirement: c.text, importance: c.group, status },
  })
  const own = readReview({ jobId, document: about }, paths)
  // The passages the person marked themselves.
  const marked = own.citations
    .filter(({ quote }) => says(quote))
    .map(({ criterion }) => match(criterion, 'partial'))
  const read = about === 'letter' ? [about] : ([about, `${about}-main`, 'eu-enterprise'] as const)
  for (const document of read) {
    const review = document === about ? own.review : assessment({ jobId, document }, paths)
    if (!review || review.pending || !words(review.text).includes(line)) continue
    const found = review.findings.flatMap(({ number, status, quotes }) =>
      status !== 'missing' && quotes.some(says) ? match(review.criteria[number - 1], status) : [],
    )
    return [...marked, ...found]
  }
  return marked.length ? marked : undefined
}

const chosenKinds = ['accept', 'edit', 'undo'] as const
/** When the person ticked this document or applied with it. Undefined when they did not yet. */
async function finishedAt(db: Db, jobId: string, document: 'resume' | 'letter') {
  const [job, last] = await Promise.all([
    db
      .selectFrom('jobApplierApplications')
      .select('dataJson')
      .where('jobId', '=', jobId)
      .executeTakeFirst(),
    db
      .selectFrom('jobApplierLearningEvents')
      .select((e) => e.fn.max('atMs').as('atMs'))
      .where('jobId', '=', jobId)
      .where('kind', 'in', document === 'letter' ? ['submitted'] : ['completed', 'submitted'])
      .executeTakeFirst(),
  ])
  const state = job && JobState.parse(JSON.parse(job.dataJson))
  if (!state || !(state.completed.includes(document) || submitted(state))) return undefined
  // Older ones have no time, so anything the person said counts for more.
  return Number(last?.atMs ?? 0)
}

/** One side's approved lines as the résumé stands now. */
async function standing(
  db: Db,
  { jobId, region, finished }: { jobId: string; region: Region; finished?: number },
  requirements: Requirements,
  removed: Removed,
  paths: Paths,
) {
  const resume = mainResume(jobId, region, paths)
  const [events, suggestions, lines, matches] = await Promise.all([
    db
      .selectFrom('jobApplierLearningEvents')
      .select(['kind', 'field', 'textBefore', 'textAfter', 'atMs'])
      .where('resume', '=', resume)
      // What they wrote in the main résumé is in the job's copy too.
      .where((e) => e.or([e('jobId', '=', jobId), e('jobId', 'is', null)]))
      .where('kind', 'in', chosenKinds)
      .orderBy('eventId', 'desc')
      .execute(),
    suggestionsFor(db, jobId, resume),
    db
      .selectFrom('jobApplierApprovedLines')
      .selectAll()
      .where('jobId', '=', jobId)
      .where('region', '=', region)
      .execute(),
    db
      .selectFrom('jobApplierApprovedMatches')
      .selectAll()
      .where('jobId', '=', jobId)
      .where('region', '=', region)
      .execute(),
  ])
  const { template, fields } = editorSnapshot(region, paths.root, jobId)
  return linesOf(template, fields).flatMap(({ field, section, place, text }) => {
    // A line with an open prompt is not finished.
    if (/\[\[|\]\]/.test(text)) return []
    const history = events.filter((event) => event.field === field)
    const chosen = history.find((e) => e.kind !== 'undo' && oneLine(e.textAfter ?? '') === text)
    const before = lines.find((line) => line.field === field)
    const approved = [
      chosen?.atMs,
      finished,
      before?.text === text ? before.approvedMs : undefined,
    ].filter((at) => at !== undefined)
    if (!approved.length) return []

    const known = (wording: string): Match[] | undefined => {
      const read = checked(jobId, region, wording, requirements, paths)
      if (read) return read
      if (before?.text === wording) return matches.filter((match) => match.field === field)
      const suggestion = suggestions.find(
        (s) =>
          s.field === field && [s.proposedText, acceptedText(s)].map(oneLine).includes(wording),
      )
      return (
        suggestion &&
        idsOf(suggestion.requirementIdsJson).flatMap((id) => {
          const requirement = requirements.find((r) => r.id === id)
          if (!requirement) return []
          const { text, group: importance } = criterionOf(requirement)
          return { requirementId: id, requirement: text, importance, status: 'partial' as const }
        })
      )
    }
    // A line reworded by hand keeps what its earlier wording was for, until a check reads it.
    let found = known(text)
    for (const { textBefore } of history) {
      const earlier = oneLine(textBefore ?? '')
      if (found || !earlier) break
      // Not what the person removed from it before they reworded it.
      const wordings = history.flatMap((e) =>
        [e.textBefore, e.textAfter].map((t) => oneLine(t ?? '')),
      )
      found = known(earlier)
        ?.filter((match) => !removed(wordings, requirementOf(match)))
        .map((match) => ({ ...match, status: 'partial' }))
    }
    const line = { section, place, text, approvedMs: Math.max(...approved) }
    return withMatches({ jobId, region, field }, line, found ?? [])
  })
}

const requirementOf = ({ requirementId: id, requirement: text }: Match) => ({ id, text })
/** A line and its matches as they are stored, each requirement once. */
function withMatches<Line extends object>(
  key: { jobId: string; region: Region; field: string },
  line: Line,
  found: Match[],
) {
  const each = new Map(found.map((match) => [match.requirementId, match]))
  return {
    line: { ...key, ...line },
    matches: [...each.values()].map(({ requirementId, requirement, importance, status }) => ({
      ...key,
      ...{ requirementId, requirement, importance, status },
    })),
  }
}

/** The approved sentences of the letter that show a requirement. The others are of no use again. */
async function standingLetter(
  db: Db,
  { jobId, exported }: { jobId: string; exported: boolean },
  requirements: Requirements,
  removed: Removed,
  paths: Paths,
) {
  const letter = await savedLetter(db, jobId, paths)
  if (!letter) return []
  const [finished, lines, matches] = await Promise.all([
    finishedAt(db, jobId, 'letter'),
    db
      .selectFrom('jobApplierApprovedLines')
      .select(['field', 'approvedMs'])
      .where('jobId', '=', jobId)
      .where('section', '=', 'sentence')
      .execute(),
    db.selectFrom('jobApplierApprovedMatches').selectAll().where('jobId', '=', jobId).execute(),
  ])
  const said = [...letter.approvedMs, finished, exported ? Date.now() : undefined]
  const { review, citations } = readReview({ jobId, document: 'letter' }, paths)
  const read = [...sentencesOf(review?.text ?? ''), ...citations.map(({ quote }) => quote)]
  /** Like a line of the résumé: one reworded by hand keeps what it was for, until a check reads it. */
  const earlier = (text: string) =>
    [...new Set(read)]
      .filter((each) => reworded(each, text))
      .flatMap((each) =>
        (checked(jobId, 'letter', each, requirements, paths) ?? [])
          .filter((match) => !removed([oneLine(each)], requirementOf(match)))
          .map((match) => ({ ...match, status: 'partial' as const })),
      )
  return letter.sentences.flatMap((text) => {
    // A sentence with an open prompt is not finished.
    if (/\[\[|\]\]/.test(text)) return []
    const field = sentenceKey(text)
    const before = lines.find((line) => line.field === field)
    // One that was approved before keeps its time, so a later edit of another does not renew it.
    const approved = before ? [before.approvedMs] : said.filter((at) => at !== undefined)
    const kept = matches.filter((match) => match.field === field)
    const found =
      checked(jobId, 'letter', text, requirements, paths) ?? (kept.length ? kept : earlier(text))
    if (!approved.length || !found.length) return []
    const line = {
      section: 'sentence' as const,
      place: '',
      text,
      approvedMs: Math.max(...approved),
    }
    return withMatches({ jobId, region: letter.region, field }, line, found)
  })
}

/**
 * Brings a job's approved lines up to date with its résumé and letter, whatever was saved before.
 * `exported` names what the person just exported, which approves every line in it.
 */
export async function saveApprovedLines(
  { kysely, catalogSheets }: Services,
  jobId: string,
  exported?: Exported,
  paths = jobApplierPaths(),
) {
  const used = jobRegion(jobId, loadJob(jobId, paths), paths)
  const [finished, requirements, removed] = await Promise.all([
    finishedAt(kysely, jobId, 'resume'),
    requirementsOf(catalogSheets, jobId, paths),
    removedMatches(kysely),
  ])
  const sides = await Promise.all([
    standingLetter(
      kysely,
      { jobId, exported: exported === 'letter' },
      requirements,
      removed,
      paths,
    ),
    ...regions
      .filter((region) => hasEditor(region, paths.root))
      .map((region) => {
        const sent = used ? used.toLowerCase() === region : hasCopy(paths.root, region, jobId)
        const at = exported === region ? Date.now() : sent ? finished : undefined
        return standing(kysely, { jobId, region, finished: at }, requirements, removed, paths)
      }),
  ])
  const lines = sides.flat().map(({ line }) => line)
  const matches = sides.flat().flatMap((each) => each.matches)
  await kysely.transaction().execute(async (tx) => {
    await tx.deleteFrom('jobApplierApprovedMatches').where('jobId', '=', jobId).execute()
    await tx.deleteFrom('jobApplierApprovedLines').where('jobId', '=', jobId).execute()
    if (lines.length) await tx.insertInto('jobApplierApprovedLines').values(lines).execute()
    // SQLite limits the values of one statement.
    for (let i = 0; i < matches.length; i += 100)
      await tx
        .insertInto('jobApplierApprovedMatches')
        .values(matches.slice(i, i + 100))
        .execute()
  })
}

/** Approves the lines of the résumé whose PDF the person asked for, if it is a job's own copy. */
export async function approveExported(services: Services, resumeId: string) {
  const row = await services.kysely
    .selectFrom('jobApplierResumes')
    .select(['jobId', 'region', 'folder'])
    .where('id', '=', resumeId)
    .executeTakeFirst()
  if (row?.jobId && row.folder === jobFolder(row.region, row.jobId))
    await saveApprovedLines(services, row.jobId, row.region)
}

/** The jobs that can have approved lines already: one with a copy or a letter, or one that is done. */
export async function jobsWithLines(db: Db, paths = jobApplierPaths()) {
  const jobs = await trackedJobs(db)
    .leftJoin('jobApplierApplications as a', 'a.jobId', 'j.jobId')
    .select(['j.jobId', 'a.dataJson'])
    .execute()
  return jobs
    .filter(({ jobId, dataJson }) => {
      if (regions.some((region) => hasCopy(paths.root, region, jobId))) return true
      if (readDraft(jobId, paths).current?.text.trim()) return true
      const state = dataJson && JobState.parse(JSON.parse(dataJson))
      return !!state && (state.completed.includes('resume') || submitted(state))
    })
    .map(({ jobId }) => jobId)
}

/** When the person last turned down, undid, reworded or removed each text. */
export async function takenBack(db: Db, jobId: string, document: 'resume' | 'letter') {
  if (document === 'letter') {
    const rows = await db.selectFrom('jobApplierLetterWordingGone').selectAll().execute()
    return new Map(rows.map(({ text, goneMs }) => [text, goneMs]))
  }
  const events = await db
    .selectFrom('jobApplierLearningEvents as e')
    .leftJoin('jobApplierLearningSuggestions as s', 's.suggestionId', 'e.suggestionId')
    .select(['e.kind', 'e.jobId', 'e.reason', 'e.textBefore', 'e.textAfter', 'e.atMs'])
    .select('s.proposedText')
    .where('e.kind', 'in', [...chosenKinds, 'reject'])
    .orderBy('e.eventId')
    .execute()
  const gone = new Map<string, number>()
  for (const { kind, atMs, ...event } of events) {
    const after = oneLine(event.textAfter ?? '')
    const text = oneLine((kind === 'reject' ? event.proposedText : event.textBefore) ?? '')
    // “Irrelevant” is about that job, and says nothing against the wording.
    const elsewhere = event.reason === 'irrelevant' && event.jobId !== jobId
    // Accepting another line in its place says nothing about this one in other résumés.
    if (kind !== 'accept' && text && text !== after && !elsewhere) gone.set(text, atMs)
    // What an undo brings back is theirs again too.
    if (kind !== 'reject') gone.delete(after)
  }
  return gone
}

/**
 * Every approved line of one kind with one requirement it shows, the newest first, without the
 * matches the person removed.
 */
export async function approvedMatches(db: Db, document: 'resume' | 'letter') {
  const [rows, removed] = await Promise.all([
    trackedJobs(db)
      .innerJoin('jobApplierApprovedLines as l', 'l.jobId', 'j.jobId')
      .innerJoin('jobApplierApprovedMatches as m', (join) =>
        join
          .onRef('m.jobId', '=', 'l.jobId')
          .onRef('m.region', '=', 'l.region')
          .onRef('m.field', '=', 'l.field'),
      )
      .select(['c.product', 'c.summary', 'l.region', 'l.section', 'l.place', 'l.text'])
      .select(['l.approvedMs', 'm.requirementId', 'm.requirement', 'm.importance', 'm.status'])
      .where('l.section', document === 'letter' ? '=' : '!=', 'sentence')
      .orderBy('l.approvedMs', 'desc')
      .orderBy('l.jobId')
      .orderBy('l.field')
      // What a line shows in full goes before what it only touches on.
      .orderBy('m.status')
      .orderBy('m.requirementId')
      .execute(),
    removedMatches(db),
  ])
  return {
    removed,
    rows: rows.filter((row) => !removed([row.text], requirementOf(row))),
  }
}

const mostLines = 40
const mostRequirements = 4
type Offer = z.infer<typeof ApprovedLine>
/**
 * The approved lines this document could use, each with the fields it may go to: a bullet only under
 * the employer and role it stood under, and a sentence anywhere in a letter, unless it is about
 * another employer. Those for a requirement this job has too come first, by its rank, then those for
 * one that overlaps, then the newest. Which requirements are the same or overlap is what the
 * assistant judged before (`similar-requirements.ts`). A line for none of them is left out.
 */
export async function approvedLinesFor(
  db: Db,
  {
    id,
    document,
    region,
    company,
    editable,
    requirements,
  }: Pick<
    z.infer<typeof DocumentContext>,
    'id' | 'document' | 'region' | 'company' | 'editable' | 'requirements'
  >,
  paths = jobApplierPaths(),
): Promise<Offer[]> {
  const side = region === 'EU' ? 'eu' : 'us'
  const [{ rows, removed }, gone] = await Promise.all([
    approvedMatches(db, document),
    takenBack(db, id, document),
  ])
  if (!rows.length) return []
  const linkOf = await requirementLinks(db, removed)
  const letter = document === 'letter'
  const { template, fields } = editorSnapshot(side, paths.root, id)
  const here = linesOf(template, fields)
  const own = Object.values(fields).join('\n')
  const found = new Map<
    string,
    Pick<Offer, 'text' | 'fields' | 'from'> & {
      shows: Map<string, { id: string; text: string; status: Match['status'] }>
    }
  >()
  for (const { section, place, text, approvedMs, ...row } of rows) {
    // This document's own lines stand in it, or were replaced.
    if (row.jobId === id && (letter || row.region === side)) continue
    if ((gone.get(text) ?? -1) > approvedMs) continue
    if (letter && row.company !== company && aboutEmployer(text, row, own)) continue
    const places = here.filter(
      (line) => line.section === section && (section !== 'bullet' || samePlace(line.place, place)),
    )
    const allowed = places
      .map(({ field }) => field)
      .filter((field) => editable.some((each) => each.field === field))
    if (!letter && (!allowed.length || places.some((line) => line.text === text))) continue
    const key = JSON.stringify([text, allowed])
    const line = found.get(key) ?? {
      ...{ text, fields: allowed, from: `${row.title}, ${row.company}` },
      shows: new Map(),
    }
    if (line.shows.get(row.requirementId)?.status !== 'covered')
      line.shows.set(row.requirementId, {
        ...{ id: row.requirementId, text: row.requirement, status: row.status },
      })
    found.set(key, line)
  }
  return [...found.values()]
    .flatMap(({ shows, ...line }) => {
      const all = [...shows.values()]
      const links = requirements.map((r, i) => ({ ...linkOf(r, line.text, all), rank: i + 1 }))
      const linked = links.flatMap(({ link, rank }) => (link ? [{ ...link, rank }] : []))
      if (!linked.length) return []
      const [overlaps, same] = [true, false].map((partly) =>
        linked.filter(({ judged }) => (judged?.relation === 'overlapping') === partly),
      )
      const notFor = links.flatMap(({ refused, rank }) => (refused ? [rank] : []))
      const showed = [...same, ...overlaps].map(({ shown }) => shown.text)
      const texts = [...new Set([...showed, ...all.map(({ text }) => text)])]
      return [
        {
          ...{ ...line, requirements: texts.slice(0, mostRequirements) },
          ranks: same.map(({ rank }) => rank),
          ...(overlaps.length && {
            overlaps: overlaps.map(({ rank, judged }) => ({ rank, part: judged!.part })),
          }),
          ...(notFor.length && { notFor }),
        },
      ]
    })
    .sort((a, b) => firstRank(a) - firstRank(b))
    .slice(0, mostLines)
    .map((line, i) => ({ id: 'A' + (i + 1), ...line }))
}
/** Every line for the same requirement goes before one that only overlaps. */
const firstRank = ({ ranks, overlaps }: Pick<Offer, 'ranks' | 'overlaps'>) =>
  ranks[0] ?? 1e6 + (overlaps?.[0].rank ?? 0)
