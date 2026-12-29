import { join } from 'node:path'
import type { z } from 'zod'
import { NotFoundError } from '#pikku/error'
import type { SingletonServices } from '#pikku/function'
import { readReview } from '../job-applier/assessment.js'
import { documentProposals } from '../job-applier/document-proposals.js'
import { editorSnapshot, hasCopy, renderDraft } from '../job-applier/drafts.js'
import type { GoogleSheetsGateway } from '../job-applier/google-sheets.js'
import { readDraft, type LetterDraft } from '../job-applier/letters.js'
import { readJobSearch } from '../job-applier/onboarding.js'
import { runPath } from '../job-applier/outline.js'
import { DocumentContext, Proposal } from '../job-applier/outline.schemas.js'
import { editorRequirements } from '../job-applier/requirements.js'
import {
  applicationFolder,
  jobApplierPaths,
  listFolder,
  loadCatalog,
  readJson,
} from '../job-applier/storage.js'
import { blank, documentComments, grouped } from './comments.js'
import type {
  DocumentComments,
  EarlierVersionInput,
  EarlierVersions,
  LetterSources,
  SubmissionReview,
} from './review.schemas.js'

export type Services = Pick<SingletonServices, 'kysely'> &
  Partial<Pick<SingletonServices, 'workflowService'>> & { catalogSheets: GoogleSheetsGateway }
type Side = 'us' | 'eu'
type Paths = ReturnType<typeof jobApplierPaths>

const letterHistory = (jobId: string, paths: Paths) =>
  join(applicationFolder(jobId, paths), 'letter-history')
/** Files the app wrote before it was in TypeScript are named by nanoseconds, the others by milliseconds. */
function fileTime(name: string) {
  let time = parseInt(name)
  while (time >= 1e14) time /= 1000
  return Math.floor(time)
}
const saved = (folder: string) =>
  listFolder(folder)
    .filter((id) => /^\d+-.*\.json$/.test(id))
    .map((id) => ({ id, atMs: fileTime(id) }))
    .sort((a, b) => b.atMs - a.atMs)

function earlierLetters(jobId: string, paths: Paths) {
  const folder = letterHistory(jobId, paths)
  return saved(folder).flatMap((version) => {
    const { text } = readJson<Partial<LetterDraft>>(join(folder, version.id), {})
    return text?.trim() ? [{ ...version, text }] : []
  })
}
/** A text that stood this long before the next save was not just a moment of typing. */
const pauseMs = 30 * 60_000
/**
 * The versions a person would know, of `all` from new to old. Every pause in typing saves a file, so
 * this keeps the text that each stretch of editing ended with, the oldest one, and no text twice.
 */
function worthReading(all: { id: string; atMs: number; text: string }[], current: string) {
  const stood = all
    // The same text saved again goes on standing.
    .filter(({ text }, i) => text !== all[i - 1]?.text)
    .filter(({ atMs, text }) => {
      const before = all.find((older) => older.atMs < atMs && older.text !== text)
      return !before || atMs - before.atMs >= pauseMs
    })
  const seen = new Set([current])
  return stood.flatMap(({ id, atMs, text }) => {
    if (seen.has(text)) return []
    seen.add(text)
    return [{ id, atMs }]
  })
}
const resumeCopy = (jobId: string, region: Side, { root }: Paths) =>
  hasCopy(root, region, jobId) ? editorSnapshot(region, root, jobId) : null

/** The texts that were replaced later, newest first. Files in between stay on disk and are not listed. */
export function earlierVersions(
  jobId: string,
  region: Side,
  paths = jobApplierPaths(),
): z.infer<typeof EarlierVersions> {
  const copy = resumeCopy(jobId, region, paths)
  const fields = (value: Record<string, string>) => JSON.stringify(Object.entries(value).sort())
  const folder = copy && join(copy.folder, 'history')
  const resumes = folder
    ? saved(folder).map((each) => ({ ...each, text: fields(readJson(join(folder, each.id))) }))
    : []
  return {
    resume: copy ? worthReading(resumes, fields(copy.fields)) : [],
    letter: worthReading(earlierLetters(jobId, paths), readDraft(jobId, paths).current?.text ?? ''),
  }
}

/** The texts as they are saved now, for a job without a copy of what was sent. */
export function savedDocuments(jobId: string, region: Side, paths = jobApplierPaths()) {
  const copy = resumeCopy(jobId, region, paths)
  return {
    resume: copy ? renderDraft(copy.template, copy.fields) : '',
    letter: readDraft(jobId, paths).current?.text ?? '',
  }
}

export function earlierVersion(
  { jobId, document, region, id }: z.infer<typeof EarlierVersionInput>,
  paths = jobApplierPaths(),
) {
  if (document === 'letter') {
    const letter = earlierLetters(jobId, paths).find((version) => version.id === id)
    if (letter) return letter.text
  } else {
    const copy = resumeCopy(jobId, region, paths)
    const folder = copy && join(copy.folder, 'history')
    if (folder && saved(folder).some((version) => version.id === id))
      return renderDraft(copy.template, readJson<Record<string, string>>(join(folder, id)))
  }
  throw new NotFoundError('This version is not saved.')
}

/** What the saved letter was written from. Pikku's run still holds what its writer was given. */
async function letterSources(
  { kysely, workflowService }: Services,
  jobId: string,
  paths: Paths,
): Promise<z.infer<typeof LetterSources> | null> {
  const { current } = readDraft(jobId, paths)
  if (!current?.text.trim()) return null
  const texts = [current.text, ...earlierLetters(jobId, paths).map(({ text }) => text)]
  for (const region of ['EU', 'US'] as const) {
    const key = { id: jobId, document: 'letter' as const, region }
    const runId = readJson<string | null>(runPath(key, paths), null)
    const run = runId && (await workflowService?.getRun(runId))
    if (!run) continue
    const given = DocumentContext.safeParse(run.input).data
    const written = Proposal.safeParse(run.output).data
    // The last letter that was generated may be one the person said no to.
    if (!given || !written || !texts.includes(written.text)) continue
    const { requirements, sections, profileFacts, companyInfo } = given
    const { notes = [] } = JSON.parse(given.notes) as {
      notes?: { kind: string; body: string; requirements: number[] }[]
    }
    return {
      generated: true,
      ...{ requirements, sections, facts: profileFacts, company: companyInfo },
      notes: notes.map(({ kind, body, requirements: ranks }) => ({
        ...{ kind, body },
        requirements: ranks.flatMap((rank) => requirements[rank - 1]?.text ?? []),
      })),
    }
  }
  const links = await kysely
    .selectFrom('jobApplierNarrativeLinks as link')
    .innerJoin('jobApplierNarratives as n', 'n.id', 'link.narrativeId')
    .select(['n.body', 'link.kind', 'link.requirement'])
    .distinct()
    .where('link.jobId', '=', jobId)
    .where('link.kind', 'in', ['dictation', 'exclusion', 'editorial'])
    .execute()
  if (!links.length) return null
  const notes = grouped(links, ({ kind, body }) => JSON.stringify([kind, body]))
  return {
    ...{ generated: false, requirements: [], sections: [], facts: [], company: '' },
    notes: [...notes.values()].map((same) => ({
      ...{ kind: same[0].kind, body: same[0].body },
      requirements: same.map(({ requirement }) => requirement),
    })),
  }
}

/** Adds the last generated letter, when what the person answered to it is not on record. */
async function letterComments(
  services: Services,
  jobId: string,
  comments: z.infer<typeof DocumentComments>,
  paths: Paths,
) {
  const known = new Set(comments.history.map(({ id }) => id))
  const used = [
    readDraft(jobId, paths).current?.text,
    ...earlierLetters(jobId, paths).map(({ text }) => text),
  ]
  for (const each of await documentProposals(services, jobId, 'letter', paths)) {
    if (!('proposal' in each) || each.state === 'rejected' || known.has('letter-' + each.runId))
      continue
    const { text } = each.proposal
    const accepted = used.includes(text)
    const letter = {
      ...blank,
      ...{ id: 'letter-' + each.runId, kind: 'letter' as const, author: 'assistant' as const },
      after: text,
    }
    if (each.state === 'waiting') comments.open.unshift({ ...letter, state: 'open' })
    else
      comments.history.push({
        ...letter,
        state: accepted ? 'accepted' : each.state === 'settled' ? 'rejected' : 'replaced',
      })
  }
  return comments
}

/** What an application's documents were judged by, made from and discussed with, as it is now. */
export async function submissionReview(
  services: Services,
  jobId: string,
  region: Side,
  paths = jobApplierPaths(),
): Promise<z.infer<typeof SubmissionReview>> {
  const { kysely, catalogSheets } = services
  const comments = (document: 'resume' | 'letter', region: Side) =>
    documentComments(kysely, { jobId, document, region }, paths)
  const letterRegion = readDraft(jobId, paths).current?.region
  const posting = !!loadCatalog(paths)[jobId]?.versions?.length
  const [requirements, letterFrom, resume, letter] = await Promise.all([
    posting
      ? readJobSearch(kysely)
          .then((search) => editorRequirements(catalogSheets, jobId, paths, search))
          // A posting that cannot be read must not keep anyone from recording what they sent.
          .catch(() => null)
      : null,
    letterSources(services, jobId, paths),
    comments('resume', region),
    comments('letter', letterRegion ? (letterRegion === 'EU' ? 'eu' : 'us') : region).then(
      (found) => letterComments(services, jobId, found, paths),
    ),
  ])
  return {
    requirements: requirements && {
      status: requirements.status,
      requirements: requirements.requirements,
    },
    assessments: {
      resume: readReview({ jobId, document: region }, paths),
      letter: readReview({ jobId, document: 'letter' }, paths),
    },
    letterFrom,
    comments: { resume, letter },
  }
}
