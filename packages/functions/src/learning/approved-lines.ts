// The résumé lines and letter sentences the person approved, with the requirements each one meets, so
// that the next document uses their wording before anything new is written. A line is approved when
// the person accepted it, wrote it, or left it in a résumé that they completed or exported. A sentence is
// approved when they exported or applied with the letter it stands in.
import { generatedLetter } from '../job-applier/generated-letter.js'
import type { z } from 'zod'
import type { SingletonServices } from '../application-types.js'
import { assessment, criterionOf, readReview } from '../job-applier/assessment.js'
import type { Criterion } from '../job-applier/assessment.schemas.js'
import { words } from '../job-applier/document-evidence.js'
import { editorSnapshot, hasCopy, hasEditor, jobFolder, jobRegion } from '../job-applier/drafts.js'
import { readDraft } from '../job-applier/letters.js'
import { MissingPostingError, PostingArchiveError } from '../job-applier/missing-posting.js'
import type {
  ApprovedLine,
  DocumentContext,
  LookedUpResume,
} from '../job-applier/outline.schemas.js'
import { editorRequirements, requirementId } from '../job-applier/requirements.js'
import { digest, jobApplierPaths, loadCatalog } from '../job-applier/storage.js'
import { submitted } from '../job-applier/submission.js'
import { JobState } from '../job-applier/tracker.schemas.js'
import { trackedJobs } from '../job-applier/tracked-jobs.js'
import { acceptedText, idsOf, mainResume, suggestionsFor, type Db } from './learning-store.js'
import {
  approvedDocument,
  currentDocument,
  documentLines,
  documentVersion,
  exportsOf,
  linesOf,
  lineUses,
  recordExport,
  resumeText,
  sectionsOfKind,
  sentDocuments,
  surroundings,
  type DocumentName,
  type How,
  type Line,
} from './approvals.js'
import type { LineMark } from './learning.schemas.js'
import { aboutEmployer, oneLine, reworded, sentencesOf, side } from './letter-lines.js'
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
type Match = {
  requirementId: string
  requirement: string
  importance: 'core' | 'preferred'
  status: 'covered' | 'partial'
}
const regions = ['us', 'eu'] as const
const documents = ['us', 'eu', 'us-main', 'eu-main', 'eu-enterprise', 'letter'] as const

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
  const letter = readDraft(jobId, paths).current?.text
  return {
    mark: digest(JSON.stringify([last?.id ?? 0, checks, letter, await exportsOf(db, jobId)])),
  }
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
const requirementOf = ({ requirementId: id, requirement: text }: Match) => ({ id, text })
/** All that the person approved in one document at one time, or a single line of it. */
type Approval = { document: DocumentName; region: Region; how: How; at: number; version?: string }
type Approved = Approval & { lines: Line[] }

/** What the person did to the wording of one side of the résumé, the newest first. */
const wordingEvents = (db: Db, jobId: string, resume: ReturnType<typeof mainResume>) =>
  db
    .selectFrom('jobApplierLearningEvents')
    .select(['kind', 'field', 'textBefore', 'textAfter', 'atMs'])
    .where('resume', '=', resume)
    // What they wrote in the main résumé is in the job's copy too.
    .where((e) => e.or([e('jobId', '=', jobId), e('jobId', 'is', null)]))
    .where('kind', 'in', chosenKinds)
    .orderBy('eventId', 'desc')
    .execute()
type Events = Awaited<ReturnType<typeof wordingEvents>>

/**
 * What the person approved in the documents of a job, as its records say it: each export, the
 * application, and the résumé lines that they accepted, wrote or completed and that stand in it now.
 */
async function approvedIn(
  db: Db,
  jobId: string,
  sides: { region: Region; events: Events }[],
  paths: Paths,
): Promise<Approved[]> {
  const [exports, sent, row, completed] = await Promise.all([
    exportsOf(db, jobId),
    sentDocuments(db, jobId),
    db
      .selectFrom('jobApplierApplications')
      .select('dataJson')
      .where('jobId', '=', jobId)
      .executeTakeFirst(),
    db
      .selectFrom('jobApplierLearningEvents')
      .select((e) => e.fn.max('atMs').as('atMs'))
      .where('jobId', '=', jobId)
      .where('kind', '=', 'completed')
      .executeTakeFirst(),
  ])
  const state = row && JobState.parse(JSON.parse(row.dataJson))
  // A job applied for without the app may have no posting. Its own copies then say which side it used.
  const job = loadCatalog(paths)[jobId]
  const used = job && jobRegion(jobId, job, paths).toLowerCase()
  const all: Approved[] = exports.flatMap(({ document, region, version, exportedMs: at }) => {
    const saved = documentVersion({ jobId, document, region }, version, paths)
    const about = { document, region, version, how: 'exported' as const, at }
    return saved ? [{ ...about, lines: saved.lines }] : []
  })
  if (sent)
    for (const document of ['resume', 'letter'] as const) {
      const about = { document, region: sent.region, how: 'submitted' as const, at: sent.at }
      all.push({ ...about, lines: documentLines(document, sent[document]) })
    }
  // Applied without the app, such as one that only an email told of: it has no copy of what was sent.
  const applied = !sent && !!state && submitted(state)
  const appliedAt = Date.parse(state?.submittedAt ?? '') || 0
  const region = side(readDraft(jobId, paths).current?.region ?? 'US')
  const letter = applied && currentDocument({ jobId, document: 'letter', region }, paths)
  if (letter)
    all.push({
      ...{ document: 'letter', region, version: letter.version },
      ...{ how: 'submitted', at: appliedAt, lines: letter.lines },
    })
  for (const { region, events } of sides) {
    const { lines, version } = currentDocument({ jobId, document: 'resume', region }, paths)!
    const about = { document: 'resume' as const, region, version }
    if (used ? used === region : hasCopy(paths.root, region, jobId)) {
      if (applied) all.push({ ...about, how: 'submitted', at: appliedAt, lines })
      if (state?.completed.includes('resume'))
        all.push({ ...about, how: 'completed', at: Number(completed?.atMs ?? 0), lines })
    }
    for (const line of lines) {
      const chosen = events.find(
        (e) =>
          e.field === line.field && e.kind !== 'undo' && oneLine(e.textAfter ?? '') === line.text,
      )
      const how = chosen?.kind === 'accept' ? 'accepted' : 'written'
      if (chosen) all.push({ ...about, how, at: chosen.atMs, lines: [line] })
    }
  }
  return all
}

/** Every use the person made of a line is added to those that are there. None is taken away. */
export async function saveApprovedLines(
  { kysely, catalogSheets }: Services,
  jobId: string,
  paths = jobApplierPaths(),
) {
  const [requirements, removed, saved, sides, others] = await Promise.all([
    requirementsOf(catalogSheets, jobId, paths),
    removedMatches(kysely),
    kysely
      .selectFrom('jobApplierApprovedLines as l')
      .innerJoin('jobApplierApprovedMatches as m', 'm.lineId', 'l.lineId')
      .select(['l.region', 'l.field', 'l.text'])
      .distinct()
      .where('l.jobId', '=', jobId)
      .execute(),
    Promise.all(
      regions
        .filter((region) => hasEditor(region, paths.root))
        .map(async (region) => {
          const resume = mainResume(jobId, region, paths)
          const [events, suggestions] = await Promise.all([
            wordingEvents(kysely, jobId, resume),
            suggestionsFor(kysely, jobId, resume),
          ])
          return { region, events, suggestions }
        }),
    ),
    kysely.selectFrom('jobApplierApprovedLines').select(['section', 'place', 'text']).execute(),
  ])
  const key = ({ region, field, text }: { region: string; field: string; text: string }) =>
    JSON.stringify([region, field, text])
  const matched = new Set(saved.map(key))
  const generated = await generatedLetter(kysely, jobId)
  const { review, citations } = readReview({ jobId, document: 'letter' }, paths)
  const read = [
    ...new Set([...sentencesOf(review?.text ?? ''), ...citations.map(({ quote }) => quote)]),
  ]
  const check = (about: Region | 'letter', text: string) =>
    checked(jobId, about, text, requirements, paths)
  const partly = (found: Match[]) =>
    found.map((match) => ({ ...match, status: 'partial' as const }))
  const sideOf = (region: Region) => sides.find((each) => each.region === region)

  /** What a line shows. One reworded by hand shows what it did before, until a check reads it. */
  function shows(document: DocumentName, region: Region, { field, text }: Line): Match[] {
    const found = check(document === 'letter' ? 'letter' : region, text)
    if (found || matched.has(key({ region, field, text }))) return found ?? []
    if (document === 'letter')
      return partly(
        read
          .filter((each) => reworded(each, text))
          .flatMap((each) =>
            (check('letter', each) ?? []).filter(
              (match) => !removed([oneLine(each)], requirementOf(match)),
            ),
          ),
      )
    const { events = [], suggestions = [] } = sideOf(region) ?? {}
    const known = (wording: string): Match[] | undefined => {
      const suggestion = suggestions.find(
        (s) =>
          s.field === field && [s.proposedText, acceptedText(s)].map(oneLine).includes(wording),
      )
      return (
        check(region, wording) ??
        (suggestion &&
          idsOf(suggestion.requirementIdsJson).flatMap((id) => {
            const requirement = requirements.find((r) => r.id === id)
            if (!requirement) return []
            const { text, group: importance } = criterionOf(requirement)
            return { requirementId: id, requirement: text, importance, status: 'partial' as const }
          }))
      )
    }
    const history = events.filter((event) => event.field === field)
    // Not what the person removed from it before they reworded it.
    const wordings = history.flatMap((e) =>
      [e.textBefore, e.textAfter].map((t) => oneLine(t ?? '')),
    )
    const own = known(text)
    if (own) return own
    for (const { textBefore } of history) {
      const earlier = known(oneLine(textBefore ?? ''))
      if (earlier && oneLine(textBefore ?? ''))
        return partly(earlier.filter((match) => !removed(wordings, requirementOf(match))))
    }
    return []
  }
  /** The approved wording that this one is a small change of, as its writer said or as it reads. */
  function adaptedFrom({ section, place, field, text }: Line, region: Region) {
    const said =
      section === 'sentence'
        ? generated?.adapted?.find((each) => oneLine(each.text) === text)?.earlier
        : sideOf(region)?.suggestions.find(
            (s) => s.field === field && oneLine(acceptedText(s)) === text,
          )?.adaptedFrom
    if (said) return oneLine(said)
    if (others.some((each) => each.text === text)) return null
    const near = others.find(
      (each) =>
        each.section === section &&
        (section !== 'bullet' || samePlace(each.place, place)) &&
        reworded(each.text, text),
    )
    return near?.text ?? null
  }

  const approved = await approvedIn(kysely, jobId, sides, paths)
  const all = new Map(
    approved.flatMap(({ document, region, lines }) =>
      lines.map((line) => [key({ region, ...line }), { document, region, line }] as const),
    ),
  )
  const rows = [...all.values()].map(({ region, line }) => ({
    ...{ jobId, region, ...line },
    adaptedFrom: adaptedFrom(line, region),
  }))
  await kysely.transaction().execute(async (tx) => {
    for (const some of chunks(rows))
      await tx
        .insertInto('jobApplierApprovedLines')
        .values(some)
        .onConflict((c) =>
          c
            .columns(['jobId', 'region', 'field', 'text'])
            .doUpdateSet((e) => ({ place: e.ref('excluded.place') })),
        )
        .execute()
    const ids = new Map(
      (
        await tx
          .selectFrom('jobApplierApprovedLines')
          .select(['lineId', 'region', 'field', 'text'])
          .where('jobId', '=', jobId)
          .execute()
      ).map((row) => [key(row), row.lineId]),
    )
    const matches = [...all].flatMap(([id, { document, region, line }]) =>
      [...new Map(shows(document, region, line).map((m) => [m.requirementId, m])).values()].map(
        (match) => ({ lineId: ids.get(id)!, ...match }),
      ),
    )
    for (const some of chunks(matches))
      await tx
        .insertInto('jobApplierApprovedMatches')
        .values(some)
        .onConflict((c) =>
          c
            .columns(['lineId', 'requirementId'])
            .doUpdateSet((e) => ({ status: e.ref('excluded.status') })),
        )
        .execute()
    const approvals = approved.flatMap(({ region, lines, how, at: atMs, version = null }) =>
      lines.map((line) => ({ lineId: ids.get(key({ region, ...line }))!, how, atMs, version })),
    )
    for (const some of chunks(approvals))
      await tx
        .insertInto('jobApplierLineApprovals')
        .values(some)
        .onConflict((c) => c.columns(['lineId', 'how', 'atMs']).doNothing())
        .execute()
  })
}
/** SQLite limits the values of one statement. */
function* chunks<Row>(rows: Row[]) {
  for (let i = 0; i < rows.length; i += 100) yield rows.slice(i, i + 100)
}

/** Records the export of a résumé, if it is a job's own copy, and gives that job. */
export async function resumeExported(db: Db, resumeId: string, paths = jobApplierPaths()) {
  const row = await db
    .selectFrom('jobApplierResumes')
    .select(['jobId', 'region', 'folder'])
    .where('id', '=', resumeId)
    .executeTakeFirst()
  if (!row?.jobId || row.folder !== jobFolder(row.region, row.jobId)) return null
  const { jobId, region } = row
  const place = { jobId, document: 'resume' as const, region }
  await recordExport(db, place, currentDocument(place, paths)!.version)
  return jobId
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
 * matches the person removed, and where else each wording was approved.
 */
export async function approvedMatches(db: Db, document: 'resume' | 'letter') {
  const [rows, removed, usesOf] = await Promise.all([
    trackedJobs(db)
      .innerJoin('jobApplierApprovedLines as l', 'l.jobId', 'j.jobId')
      .innerJoin('jobApplierApprovedMatches as m', 'm.lineId', 'l.lineId')
      .select(['c.product', 'c.summary', 'l.region', 'l.section', 'l.place', 'l.text'])
      .select(['m.requirementId', 'm.requirement', 'm.importance', 'm.status'])
      .select((e) =>
        e
          .selectFrom('jobApplierLineApprovals as a')
          .select((a) => a.fn.max('a.atMs').as('atMs'))
          .whereRef('a.lineId', '=', 'l.lineId')
          .as('approvedMs'),
      )
      .where('l.section', sectionsOfKind(document).is, sectionsOfKind(document).sections)
      .orderBy('approvedMs', 'desc')
      .orderBy('l.jobId')
      .orderBy('l.field')
      // What a line shows in full goes before what it only touches on.
      .orderBy('m.status')
      .orderBy('m.requirementId')
      .execute(),
    removedMatches(db),
    lineUses(db, document),
  ])
  return { removed, usesOf, rows: rows.filter((row) => !removed([row.text], requirementOf(row))) }
}
/**
 * Whether the person took a wording back after they last approved it. One that went out with an
 * application stays, because rewording it in another document says nothing against it.
 */
export const isTakenBack = (
  gone: Map<string, number>,
  { text, approvedMs }: { text: string; approvedMs: number | null },
  uses: ReturnType<Awaited<ReturnType<typeof lineUses>>>,
) =>
  (gone.get(text) ?? -1) > (approvedMs ?? 0) &&
  !uses.some((use) => !use.adapted && use.approvals.some(({ how }) => how === 'submitted'))

/** About 15,000 tokens. The rest is counted, and `readRequirementLines` still lists it. */
const mostText = 60_000
/** The closest of what a line showed. All of its links count when it is chosen. */
const mostRequirements = 4
const longestContext = 700
type Offer = z.infer<typeof ApprovedLine>
/**
 * The approved lines this document could use, each with the fields it may go to: a bullet only under
 * the employer and role it stood under, and a sentence anywhere in a letter, unless it is about
 * another employer. Those for a requirement this job has too come first, by its rank, then those for
 * one that overlaps, then the one used for more jobs, then the newest. Which requirements are the same or overlap is what the
 * assistant judged before (`similar-requirements.ts`). A line for none of them is left out. `left`
 * counts those that the prompt has no room for.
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
    baseLetter,
  }: Pick<
    z.infer<typeof DocumentContext>,
    'id' | 'document' | 'region' | 'company' | 'editable' | 'requirements' | 'baseLetter'
  >,
  paths = jobApplierPaths(),
): Promise<{ lines: Offer[]; left: number }> {
  const side = region === 'EU' ? 'eu' : 'us'
  const [{ rows, removed, usesOf }, gone] = await Promise.all([
    approvedMatches(db, document),
    takenBack(db, id, document),
  ])
  if (!rows.length) return { lines: [], left: 0 }
  const linkOf = await requirementLinks(db, removed)
  const letter = document === 'letter'
  const { template, fields } = editorSnapshot(side, paths.root, id)
  const here = linesOf(template, fields)
  const own = Object.values(fields).join('\n')
  const found = new Map<
    string,
    Pick<Offer, 'text' | 'fields' | 'from'> & {
      uses: ReturnType<typeof usesOf>
      shows: Map<string, { id: string; text: string; status: Match['status'] }>
    }
  >()
  for (const { section, place, text, approvedMs, ...row } of rows) {
    const uses = usesOf(text)
    // This document's own lines stand in it, or were replaced.
    if (row.jobId === id && (letter || row.region === side)) continue
    if (isTakenBack(gone, { text, approvedMs }, uses)) continue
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
      ...{ uses: uses.filter(({ adapted }) => !adapted), shows: new Map() },
    }
    if (line.shows.get(row.requirementId)?.status !== 'covered')
      line.shows.set(row.requirementId, {
        ...{ id: row.requirementId, text: row.requirement, status: row.status },
      })
    found.set(key, line)
  }
  const offers = [...found.values()]
    .flatMap(({ shows, uses, ...line }) => {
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
          ...{ ...line, uses, requirements: texts.slice(0, mostRequirements) },
          ranks: same.map(({ rank }) => rank),
          ...(overlaps.length && {
            overlaps: overlaps.map(({ rank, judged }) => ({ rank, part: judged!.part })),
          }),
          ...(notFor.length && { notFor }),
        },
      ]
    })
    // The rows came newest first, and this keeps that order.
    .sort((a, b) => firstRank(a) - firstRank(b) || b.uses.length - a.uses.length)
  const lines: Offer[] = []
  const told = new Set<string>()
  let size = 0
  for (const { uses, ...line } of offers) {
    const [use] = uses
    const about = {
      ...line,
      approvedIn: uses.length,
      ...(use && { approval: approvalText(use.approvals[0]) }),
    }
    let context = ''
    if (letter && use) {
      const document = await approvedDocument(db, use.approvals[0].id, paths)
      context = document?.saved ? surroundings(document.saved, line.text) : ''
      // Only what adds something: not the sentence alone, a paragraph that is there already, or one
      // of the letter that the new one starts from.
      if (context.length > longestContext || oneLine(context) === line.text) context = ''
      if (told.has(context) || oneLine(baseLetter?.text ?? '').includes(oneLine(context)))
        context = ''
      told.add(context)
    }
    const offer = { id: 'A' + (lines.length + 1), ...about, ...(context && { context }) }
    size += JSON.stringify(offer).length
    if (size > mostText) break
    lines.push(offer)
  }
  return { lines, left: offers.length - lines.length }
}
/**
 * The résumés that the writer asks for by the ids of its offers, as they were submitted or approved,
 * the newest first. Two lines of the same one give it once. One that is not saved any more is left out.
 */
export async function resumesOf(
  db: Db,
  offers: Pick<Offer, 'id' | 'text'>[],
  ids: string[],
  paths = jobApplierPaths(),
): Promise<z.infer<typeof LookedUpResume>[]> {
  const usesOf = await lineUses(db, 'resume')
  const found: z.infer<typeof LookedUpResume>[] = []
  for (const { id, text: line } of offers.filter((offer) => ids.includes(offer.id))) {
    const approvals = usesOf(line)
      .filter(({ adapted }) => !adapted)
      .flatMap((use) => use.approvals.map((approval) => ({ ...approval, from: use.job.name })))
    for (const approval of approvals) {
      const saved = (await approvedDocument(db, approval.id, paths))?.saved
      const text = saved && resumeText(saved)
      if (!text) continue
      const same = found.find((each) => each.text === text)
      if (same) same.lines.push(id)
      else
        found.push({
          ...{ lines: [id], from: approval.from, approval: approvalText(approval), text },
        })
      break
    }
  }
  return found
}
/** How and when, such as “submitted 2026-12-28”. */
const approvalText = ({ how, atMs }: { how: How; atMs: number | null }) =>
  how + (atMs ? ' ' + new Date(atMs).toISOString().slice(0, 10) : '')
/** Every line for the same requirement goes before one that only overlaps. */
const firstRank = ({ ranks, overlaps }: Pick<Offer, 'ranks' | 'overlaps'>) =>
  ranks[0] ?? 1e6 + (overlaps?.[0].rank ?? 0)
