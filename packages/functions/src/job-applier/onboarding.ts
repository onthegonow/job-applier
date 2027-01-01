import { randomUUID } from 'node:crypto'
import { basename, join } from 'node:path'
import { Readable } from 'node:stream'
import type { Kysely } from 'kysely'
import type { ContentService } from '@pikku/core/services'
import type { z } from 'zod'
import type { DB } from '#job-db/schema.gen.js'
import type { SingletonServices } from '#pikku/function'
import { BadRequestError, ConflictError, NotFoundError } from '#pikku/error'
import { appName } from '../providers/adapters/plugin-files.js'
import { homeFolder, installedBrowser } from '../providers/detect.js'
import { activeAssistant } from '../providers/settings.js'
import { taskQueue } from '../providers/task-queue.js'
import { browserChoice } from '../services/background-browser.js'
import { slotInUse } from './drafts.js'
import { knownGeoIds } from '../job-search/places.js'
import { linkedInSearches } from './job-search.js'
import { onboardingGuide, resumeTreeGuide } from './onboarding-guide.js'
import {
  JobSearch,
  type MainResumeLink,
  type NextStep,
  type Onboarding,
  type ResumeCandidates,
  type SaveJobSearchInput,
  type SaveMainResumeInput,
} from './onboarding.schemas.js'
import type { ReadingState } from './resume-reading.schemas.js'
import { mainResumeReading, queueReading, resumePreferences } from './resume-reading.js'
import { savedMainName } from './resume-tree.js'
import { readScoringProfile } from './scout.js'
import { searchSuggestion } from './search-ideas.js'
import { readSearchPrioritiesState, updateTotals } from './search-priorities.js'
import {
  readAllTargets,
  readTargets,
  setTitles,
  withoutDeleted,
  writeTargets,
} from './search-targets.js'
import type { SaveSearchTargetsInput, SearchTargetsView } from './search-targets.schemas.js'
import { covering } from './title-groups.js'
import {
  jobApplierPaths,
  localIntakeUrl,
  personalFiles,
  readPersonalFile,
  type JobApplierPaths,
} from './storage.js'

type Db = Kysely<DB>
type Services = { kysely: Db; content: ContentService }

const bucket = 'files'
const extension = /\.(?:pdf|docx|md|txt)$/i
const uploaded = /^resumes\/[0-9a-f-]{36}\.(?:pdf|docx|md|txt)$/
const maxBytes = 10 * 1024 * 1024
const wrongType = 'Choose a PDF, Word (.docx), .md or .txt file. Export any other format as PDF.'

/** The person's saved search, or null before they set one. */
export async function readJobSearch(db: Db): Promise<JobSearch | null> {
  const [row, { roles, industries }] = await Promise.all([
    db.selectFrom('jobApplierJobSearch').selectAll().executeTakeFirst(),
    readTargets(db),
  ])
  if (!row) return null
  return JobSearch.parse({
    roles: roles.flatMap(({ titles }) => titles),
    targets: roles,
    industries: industries.map(({ name }) => name),
    locations: JSON.parse(row.locationsJson),
    workplaces: JSON.parse(row.workplacesJson),
    keywords: JSON.parse(row.keywordsJson),
    exclude: JSON.parse(row.excludeJson),
    queries: JSON.parse(row.queriesJson),
  })
}

const nothingToFind = ({ roles, queries }: Pick<JobSearch, 'roles' | 'queries'>) =>
  !roles.length && !queries.length

/** Whether the person ranked what matters most in a job. */
const searchPriorities = (db: Db) => readSearchPrioritiesState(db)

/** Whether the person has a main résumé that did not come from a file saved here. */
const hasMainResume = async (db: Db, { root }: JobApplierPaths) =>
  slotInUse(root, 'us') ||
  slotInUse(root, 'eu') ||
  !!(await db
    .selectFrom('jobApplierResumes')
    .select('id')
    .where('label', '=', 'main')
    .where((eb) => eb.or([eb('folder', 'is not', null), eb('fileKey', 'is not', null)]))
    .executeTakeFirst())

/** A reading that failed or found no text cannot be approved, and must not lock anybody out. */
const unapproved = (reading?: z.infer<typeof ReadingState>) =>
  reading === 'unread' || reading === 'reading' || reading === 'review'

/** Whether each of these runs has the answer to its last task, so that no worker is waited for. */
async function allAnswered(db: Db, runs: (string | null)[]) {
  const last = await Promise.all(runs.map((id) => (id ? taskQueue(db).ofRun(id) : undefined)))
  return last.length > 0 && last.every((task) => task?.state === 'answered')
}

export async function readOnboarding(
  db: Db,
  paths = jobApplierPaths(),
  workflowService?: SingletonServices['workflowService'],
): Promise<z.infer<typeof Onboarding>> {
  const [
    resume,
    inTree,
    saved,
    search,
    finished,
    reading,
    preferences,
    { readyMs, runId: ideasRun, ...suggestion },
    choice,
    priorities,
    targets,
  ] = await Promise.all([
    db.selectFrom('jobApplierMainResume').select(['name', 'savedMs']).executeTakeFirst(),
    hasMainResume(db, paths),
    db.selectFrom('jobApplierJobSearch').select('savedMs').executeTakeFirst(),
    readJobSearch(db),
    db.selectFrom('jobApplierOnboarding').select('completedMs').executeTakeFirst(),
    mainResumeReading({ kysely: db, workflowService }),
    resumePreferences(db),
    searchSuggestion({ kysely: db, workflowService }),
    browserChoice(db),
    searchPriorities(db),
    readAllTargets(db),
  ])
  const browser = { ...choice, browser: installedBrowser()?.name ?? null }
  const signedIn = choice.use === 'person' || choice.linkedin === 'signed_in'
  const assistant = activeAssistant()?.name ?? null
  // Saving a search or ending setup settles the ideas there were, like the person's no.
  const settled =
    !!saved && readyMs <= Math.max(saved.savedMs, targets.savedAt ?? 0, finished?.completedMs ?? 0)
  const suggested = {
    ...suggestion,
    ideas: suggestion.ideas && withoutDeleted(suggestion.ideas, targets.deleted),
    ...(suggestion.state === 'ready' && settled && { state: 'settled' as const }),
  }
  // Every step needs a résumé, also in a copy that already tracked jobs before there was a setup.
  const complete = !!finished && (!!resume || inTree)
  const state = {
    assistant,
    next: complete
      ? ('done' as const)
      : !assistant
        ? ('assistant' as const)
        : !resume && !inTree
          ? ('resume' as const)
          : !search || nothingToFind(search)
            ? ('search' as const)
            : browser.browser && !signedIn
              ? ('browser' as const)
              : unapproved(reading.state)
                ? ('reading' as const)
                : ('finish' as const),
    resume: resume
      ? {
          name:
            (reading.state === 'ready' && (await savedMainName(db, preferences.paper))) ||
            resume.name,
          file: resume.name,
          savedAt: resume.savedMs,
          reading: reading.state,
          ...preferences,
        }
      : null,
    search:
      search && saved
        ? {
            ...search,
            savedAt: saved.savedMs,
            linkedin: linkedInSearches(search, await knownGeoIds(db)),
            markets: Object.keys(readScoringProfile(paths, search).markets ?? {}),
          }
        : null,
    suggested,
    priorities: priorities && { saved: priorities.saved, skipped: priorities.skipped },
    browser,
  }
  return {
    ...state,
    complete,
    guide: onboardingGuide({
      ...state,
      app: appName(paths.root),
      answered: await allAnswered(db, [
        ...(reading.state === 'reading' ? [reading.runId] : []),
        ...(!search && suggested.state === 'reading' ? [ideasRun] : []),
      ]),
    }),
    // listResumes gives it at any other time.
    resumes: state.next === 'resume' || state.next === 'finish' ? resumeTreeGuide : null,
  }
}

/** What every save during setup returns beside its own result. */
export async function nextStep(
  ...from: Parameters<typeof readOnboarding>
): Promise<z.infer<typeof NextStep>> {
  const { complete, next, guide } = await readOnboarding(...from)
  return { complete, next, guide }
}

const resumeName = /r[eé]sum[eé]|(?<!\p{L})cv(?!\p{L})|curriculum/iu
// The app's own name for a résumé it made, such as Jane-Doe-US.pdf.
const exportName = /^\p{L}+(?:[-_ ]\p{L}+)+[-_ ](?:US|EU)\.pdf$/u

/** The folders where a person usually keeps a résumé. */
export const usualFolders = () =>
  ['Documents', 'Desktop', 'Downloads'].map((name) => join(homeFolder(), name))

/** Likely résumés in these folders, newest first. No file is opened. */
export async function findResumes(
  folders: string[],
  paths: JobApplierPaths = jobApplierPaths(),
): Promise<z.infer<typeof ResumeCandidates>> {
  const { files, unreadable } = await personalFiles(
    folders,
    // macOS can store é as two characters.
    (file) => {
      const name = file.normalize('NFC')
      return extension.test(name) && (resumeName.test(name) || exportName.test(name))
    },
    paths.root,
  )
  return {
    files: files
      .sort((a, b) => b.modifiedMs - a.modifiedMs)
      .slice(0, 8)
      .map(({ path, modifiedMs }) => ({
        path,
        name: basename(path),
        modifiedAt: new Date(modifiedMs).toISOString(),
      })),
    unreadable,
    note: unreadable.length
      ? `macOS has not given Job Applier access to ${unreadable.map((path) => basename(path)).join(' and ')}, so files there are not listed.`
      : null,
  }
}

/** Refuses a file that is not what its name says, so nothing unreadable is kept as a résumé. */
function check(name: string, bytes: Uint8Array) {
  const type = extension.exec(name)?.[0].toLowerCase()
  if (!type) throw new BadRequestError(wrongType)
  if (!bytes.length) throw new BadRequestError('This file is empty.')
  if (bytes.length > maxBytes) throw new BadRequestError('Choose a file of at most 10 MB.')
  const start = Buffer.from(bytes.subarray(0, 1024)).toString('latin1')
  const matches =
    type === '.pdf'
      ? start.includes('%PDF-')
      : type === '.docx'
        ? start.startsWith('PK')
        : !Buffer.from(bytes).toString('utf8').includes('\ufffd') && !bytes.includes(0)
  if (!matches) throw new BadRequestError(`This is not a readable ${type} file.`)
}

const newKey = (name: string) =>
  `resumes/${randomUUID()}${extension.exec(name)?.[0].toLowerCase() ?? ''}`

export async function resumeUpload(content: ContentService, name: string, contentType: string) {
  if (!extension.test(name)) throw new BadRequestError(wrongType)
  // Storage logs its keys, and a résumé's file name often holds a person's name.
  return content.getUploadURL({ bucket, fileKey: newKey(name), contentType })
}

const stored = async (content: ContentService, key: string) =>
  (await content.listFilesByPrefix(bucket, key)).includes(key)

async function received(
  content: ContentService,
  { path, text, upload }: z.infer<typeof SaveMainResumeInput>,
) {
  if ([path, text, upload].filter((each) => each !== undefined).length !== 1)
    throw new BadRequestError('Give a path, the text or an upload, and only one of them.')
  if (upload) {
    const { fileKey, name } = upload
    if (!uploaded.test(fileKey) || !(await stored(content, fileKey)))
      throw new BadRequestError('Upload the résumé first.')
    try {
      const bytes = await content.readFileAsBuffer({ bucket, key: fileKey })
      check(name, bytes)
      check(fileKey, bytes)
    } catch (error) {
      await content.deleteFile({ bucket, key: fileKey })
      throw error
    }
    return { fileKey, name }
  }
  const name = path === undefined ? 'Résumé.md' : basename(path)
  // Before anything is read, so that this opens nothing but documents.
  if (!extension.test(name)) throw new BadRequestError(wrongType)
  const bytes =
    path === undefined
      ? Buffer.from(text!.trim())
      : await readPersonalFile(path, homeFolder(), maxBytes)
  if (!bytes) throw new BadRequestError('No readable file of at most 10 MB is at this path.')
  check(name, bytes)
  const fileKey = newKey(name)
  if (!(await content.writeFile({ bucket, key: fileKey, stream: Readable.from([bytes]) })))
    throw new ConflictError('The résumé could not be stored. Try again.')
  return { fileKey, name }
}

/** Keeps a copy of the chosen résumé as the main one, in place of the copy before it. */
export async function saveMainResume(
  { kysely, content }: Services,
  input: z.infer<typeof SaveMainResumeInput>,
) {
  const { fileKey, name } = await received(content, input)
  const row = { fileKey, name, savedMs: Date.now() }
  try {
    const before = await kysely.transaction().execute(async (tx) => {
      const old = await tx.selectFrom('jobApplierMainResume').select('fileKey').executeTakeFirst()
      await tx
        .insertInto('jobApplierMainResume')
        .values({ id: 1, ...row })
        .onConflict((c) => c.column('id').doUpdateSet(row))
        .execute()
      await queueReading(tx)
      return old?.fileKey
    })
    if (before && before !== fileKey) await content.deleteFile({ bucket, key: before })
  } catch (error) {
    const kept = await kysely
      .selectFrom('jobApplierMainResume')
      .select('fileKey')
      .where('fileKey', '=', fileKey)
      .executeTakeFirst()
    if (!kept) await content.deleteFile({ bucket, key: fileKey })
    throw error
  }
}

export async function mainResumeLink({
  kysely,
  content,
}: Services): Promise<z.infer<typeof MainResumeLink>> {
  const row = await kysely
    .selectFrom('jobApplierMainResume')
    .selectAll()
    .executeTakeFirstOrThrow(() => new NotFoundError('No main résumé is saved yet.'))
  const url = await content.getDownloadURL({ bucket, key: row.fileKey, expiresInSeconds: 300 })
  return {
    name: row.name,
    savedAt: row.savedMs,
    url: url.startsWith('/') ? localIntakeUrl('/api' + url) : url,
  }
}

const tidy = (items: string[] = []) => [
  ...new Set(items.map((item) => item.trim()).filter(Boolean)),
]

export async function saveJobSearch(db: Db, input: z.infer<typeof SaveJobSearchInput>) {
  const locations = tidy(input.locations)
  const workplaces = [...new Set(input.workplaces)]
  const keywords = tidy(input.keywords)
  const exclude = tidy(input.exclude)
  const queries = tidy(input.queries)
  const roles = input.roles && tidy(input.roles)
  const row = {
    locationsJson: JSON.stringify(locations),
    workplacesJson: JSON.stringify(workplaces),
    keywordsJson: JSON.stringify(keywords),
    excludeJson: JSON.stringify(exclude),
    queriesJson: JSON.stringify(queries),
    savedMs: Date.now(),
  }
  await db.transaction().execute(async (tx) => {
    const before = await tx.selectFrom('jobApplierJobSearch').select('savedMs').executeTakeFirst()
    if (input.savedAt !== undefined && input.savedAt !== before?.savedMs)
      throw new ConflictError('The job search was changed meanwhile. Read it again, then save.')
    if (roles) await setTitles(tx, roles)
    // Later the person can take their last role off the list, and still change the rest.
    if (roles ? !roles.length : !before && !(await readTargets(tx)).roles.length)
      throw new BadRequestError('Name at least one role type.')
    await tx
      .insertInto('jobApplierJobSearch')
      .values({ id: 1, ...row })
      .onConflict((c) => c.column('id').doUpdateSet(row))
      .execute()
    if (roles) await updateTotals(tx, 'order')
  })
}

/** The person's roles and industries, with what their résumé suggests beside them. */
export async function readSearchTargets(
  services: Pick<SingletonServices, 'kysely' | 'workflowService'>,
): Promise<Omit<SearchTargetsView, 'scoring'>> {
  const [targets, { suggested }] = await Promise.all([
    readAllTargets(services.kysely),
    readOnboarding(services.kysely, jobApplierPaths(), services.workflowService),
  ])
  const { state, problem, ideas } = suggested
  return {
    ...targets,
    suggested: {
      ...{ state, problem },
      roles: (ideas?.roles ?? []).map(({ text: name, reason, titles }) => ({
        ...{ name, reason, titles },
        coveredBy:
          covering(targets.roles, { name, titles: titles.map(({ title }) => title) })?.name ?? null,
      })),
      industries: (ideas?.industries ?? []).map(({ text: name, reason }) => ({ name, reason })),
    },
  }
}

/** Saves the person's own order. The job search has its roles from here: without one it finds nothing. */
export async function saveSearchTargets(
  db: Db,
  { version, ...targets }: z.infer<typeof SaveSearchTargetsInput>,
) {
  await db.transaction().execute(async (tx) => {
    await writeTargets(tx, targets, version)
    await updateTotals(tx, 'order')
  })
}

export async function finishOnboarding(
  db: Db,
  workflowService?: SingletonServices['workflowService'],
) {
  const { resume, search, complete } = await readOnboarding(db, jobApplierPaths(), workflowService)
  if (complete) return
  if (!resume && !(await hasMainResume(db, jobApplierPaths())))
    throw new ConflictError('Save the main résumé first.')
  if (!search || nothingToFind(search)) throw new ConflictError('Save the job search first.')
  if (unapproved(resume?.reading))
    throw new ConflictError('The main résumé must be read and approved first.')
  await db
    .insertInto('jobApplierOnboarding')
    .values({ id: 1, completedMs: Date.now() })
    .onConflict((c) => c.column('id').doNothing())
    .execute()
}
