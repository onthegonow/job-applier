import { randomUUID } from 'node:crypto'
import { Readable } from 'node:stream'
import type { ContentService } from '@pikku/core/services'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import { load } from 'cheerio'
import type { Insertable, Kysely, Selectable, Transaction } from 'kysely'
import type { z } from 'zod'
import type { DB } from '#job-db/schema.gen.js'
import type { SingletonServices } from '#pikku/function'
import { BadRequestError, ConflictError, NotFoundError } from '#pikku/error'
import { previewMode } from '../lib/preview.js'
import { appName } from '../providers/adapters/plugin-files.js'
import { homeFolder } from '../providers/detect.js'
import {
  applyChanges,
  branches,
  editorSnapshot,
  flowing,
  flows,
  forkForJob,
  hasCopy,
  hasMadeEditor,
  hasPrompts,
  jobCopies,
  jobFolder,
  madeByApp,
  onPaper,
  pageCount,
  renderDraft,
  replaceMain,
  resume as editResume,
  slotFolder,
  slotInUse,
  slots,
  soleRegion,
  withBullets,
  retireJobCopy,
  setEnterpriseParent,
  type Draft,
} from './drafts.js'
import { JudgedScores } from './search-priorities.schemas.js'
import { readTargets } from './search-targets.js'
import { otherRole, roleOf } from './title-groups.js'
import {
  documentProposal,
  documentProposals,
  mostUrgent,
  nextForProposal,
} from './document-proposals.js'
import { finishedLetterPdf, readDraft, syncLetterPdf } from './letters.js'
import { onlyMain, resumeTreeGuide } from './onboarding-guide.js'
import { resumePreferences } from './resume-reading.js'
import { covers, industriesOf } from './resume-branch-match.js'
import {
  assembleResume,
  buildResume,
  printedResume,
  resumeFileStem,
  tailoringOf,
} from './resumes.js'
import {
  HandoffDraft,
  ResumeHandoff,
  type ForkResumeInput,
  type ForkResumeOutput,
  type ExportLetterPdfOutput,
  type ExportResumePdfsOutput,
  type ImportResumesOutput,
  type MergePreview,
  type MergeResult,
  type MergeResumeInput,
  type PreviewMergeInput,
  type ResumeNode,
  type ResumePdf,
  type ResumeTree,
  type UpdateResumeInput,
} from './resume-tree.schemas.js'
import type { PreviewResumeInput, ResumeData } from './resume.schemas.js'
import {
  defaultRegion,
  digest,
  fingerprint,
  jobApplierPaths,
  loadCatalog,
  lockedApplication,
  pathExists,
  readPersonalFile,
  readPrivate,
  writePrivate,
} from './storage.js'
import { assertOpen, editApplication } from './submission.js'
import { trackedJob, trackedJobs } from './tracked-jobs.js'

type Db = Kysely<DB>
type Content = ContentService
export type Services = { kysely: Db; content: Content }
type Workflows = Partial<Pick<SingletonServices, 'workflowService'>>
type Row = Selectable<DB['jobApplierResumes']>
type NewRow = Insertable<DB['jobApplierResumes']>
type Paper = 'us' | 'eu'
type Kind = 'fork' | 'import' | 'merge'

// The names the editor shows for these.
const slotNames = {
  us: 'US main',
  eu: 'EU main',
  'eu-enterprise': 'EU - Enterprise Life Sciences',
} as const
const rootOf = () => jobApplierPaths().root
const noSuchJob = () => new NotFoundError('No such job is tracked. Add it with addJob first.')
/** Names are compared the way a person reads them. */
const alike = (name: string) =>
  name
    .normalize('NFKC')
    .toLowerCase()
    .replace(/\p{Pd}/gu, '-')
    .replace(/\s+/gu, ' ')
    .trim()
const same = (a: string, b: string) => alike(a) === alike(b)
const slotOf = (row: Pick<Row, 'folder'>) =>
  slots.find((slot) => slotInUse(rootOf(), slot) && slotFolder(rootOf(), slot) === row.folder)
/** Whether the editor and the application of its job use this one. */
const inJob = (row: Pick<Row, 'folder' | 'jobId' | 'region'>) =>
  !!row.jobId && row.folder === jobFolder(row.region, row.jobId)

/** One change of the tree at a time, so that what was read still holds when it is written. */
const alone = <T>(run: () => Promise<T>) =>
  lockedApplication(join(jobApplierPaths().local, 'resume-tree'), run)

const allRows = (db: Db | Transaction<DB>) =>
  db.selectFrom('jobApplierResumes').selectAll().orderBy('createdMs').orderBy('id').execute()

function find(rows: Row[], id: string) {
  const row = rows.find((each) => each.id === id)
  if (!row) throw new NotFoundError('No such résumé. Call listResumes for the IDs.')
  return row
}

const jobTitle = async (db: Db | Transaction<DB>, jobId: string) => {
  const job = await trackedJob(db, jobId)
  return [job?.company, job?.title].filter(Boolean).join(' – ')
}
const jobName = async (
  db: Db | Transaction<DB>,
  jobId: string,
  parent: Pick<Row, 'location' | 'region'>,
) => {
  const title = await jobTitle(db, jobId)
  return [parent.location || parent.region.toUpperCase(), title || 'Job ' + jobId].join(' – ')
}

/** A main résumé that the app made in one paper size, and that they neither renamed nor placed. */
const untouched = ({ id, name, label, location }: Row) =>
  label === 'main' &&
  (['us', 'eu'] as const).some(
    (slot) => id === slot && name === slotNames[slot] && location === slot.toUpperCase(),
  )
const slotName = (row: Row) => slotNames[row.id === 'eu' ? 'eu' : 'us']
const withText = (row: Row) => !!row.fileKey || !!slotOf(row)

/**
 * The one main résumé made from the person's file, while they have no other. Until they choose a
 * paper size it is made in both, which is still one résumé as long as both say the same.
 */
function onlyOne(rows: Row[], paper: string | null) {
  const root = rootOf()
  const mains = rows.filter((row) => row.label === 'main' && withText(row))
  if (!mains.length || !mains.every(untouched)) return undefined
  const main = mains.find((row) => row.isDefault) ?? mains[0]
  if (mains.length === 1) return main.id === soleRegion(root) ? main : undefined
  const texts = mains.map(({ region }) =>
    hasMadeEditor(region, root) ? fingerprint(editorSnapshot(region, root).fields) : null,
  )
  return !paper && texts[0] && texts[0] === texts[1] ? main : undefined
}

/**
 * The rows with the plain name for the only main résumé. The saved name returns with a second one.
 */
function plainly(rows: Row[], paper: string | null) {
  const only = onlyOne(rows, paper)
  return only ? rows.map((row) => (row === only ? { ...row, name: onlyMain } : row)) : rows
}

/**
 * The rows a person sees. The other paper size of their only main résumé is not one more résumé,
 * and neither is a size they no longer use. What was forked from it hangs on the one that is shown.
 */
function shown(rows: Row[], paper: string | null) {
  const only = onlyOne(rows, paper)
  const main = only ?? rows.find((row) => row.label === 'main' && withText(row))
  if (!main) return rows
  const hidden = new Set(
    rows
      .filter((row) => row !== main && untouched(row) && (only || !withText(row)))
      .map(({ id }) => id),
  )
  return plainly(rows, paper)
    .filter(({ id }) => !hidden.has(id))
    .map((row) => (row.parentId && hidden.has(row.parentId) ? { ...row, parentId: main.id } : row))
}
const paperOf = async (db: Db) => (await resumePreferences(db)).paper

/**
 * What to call each résumé. Names that several share get the job's title, or else the kind of role
 * or label, then the job's ID, and at last its own ID. The saved names stay as they are.
 */
async function displayNames(db: Db, saved: Row[]) {
  const rows = plainly(saved, await paperOf(db))
  const jobs = await trackedJobs(db).execute()
  const titles = new Map(jobs.map(({ jobId, title }) => [jobId, title]))
  const options = rows.map(({ id, name, jobId, role, label }) => {
    const more = `${name} – ${(jobId && titles.get(jobId)) || role || label}`
    return [name, more, ...(jobId ? [`${more} (${jobId})`] : []), `${more} (${id})`]
  })
  const uses = new Map<string, number>()
  for (const names of options)
    for (const each of new Set(names.map(alike))) uses.set(each, (uses.get(each) ?? 0) + 1)
  return new Map(
    rows.map(({ id, name }, i) => [
      id,
      options[i].find((each) => uses.get(alike(each)) === 1) ?? name,
    ]),
  )
}

/** What the tree calls the main résumé that was made from the saved file. */
export async function savedMainName(db: Db, paper: string | null) {
  const rows = await allRows(db)
  const names = await displayNames(db, rows)
  const used = (['us', 'eu'] as const).filter((slot) => slotInUse(rootOf(), slot))
  // Before the first look at the tree there are no rows for the two sizes.
  if (onlyOne(rows, paper) || (used.length > 1 && !paper && !rows.some((r) => r.label === 'main')))
    return onlyMain
  return used
    .map((slot) => names.get(slot) ?? (used.length > 1 ? slotNames[slot] : onlyMain))
    .join(' and ')
}

export const resumePdf = 'Résumé.pdf'
export const letterPdf = 'Cover letter.pdf'
const exported = (folder: string) =>
  [resumePdf, letterPdf].some((name) => pathExists(join(folder, name)))

/** Named after the app that keeps the data, so the release candidate stays out of the real folder. */
const defaultExports = () => {
  return join(homeFolder(), 'Documents', appName(rootOf()), 'Résumés')
}
async function exportRoot(db: Db | Transaction<DB>) {
  const row = await db.selectFrom('jobApplierResumeFolder').select('path').executeTakeFirst()
  return row?.path ?? defaultExports()
}
function fullPath(path: string) {
  const full = path.trim().replace(/^~(?=\/|$)/, homeFolder())
  if (!isAbsolute(full)) throw new BadRequestError('Give the full path of the folder.')
  return resolve(full)
}
export const setResumeFolder = async (db: Db, path: string) => {
  const row = { path: fullPath(path) }
  await db
    .insertInto('jobApplierResumeFolder')
    .values({ id: 1, ...row })
    .onConflict((c) => c.column('id').doUpdateSet(row))
    .execute()
  return { folder: row.path }
}

/** A folder for a résumé's PDFs that no other one has. The name says what sets two apart. */
async function placeFor(
  tx: Transaction<DB>,
  rows: Pick<Row, 'exportFolder'>[],
  { id, name, label, jobId, role = '' }: Pick<NewRow, 'id' | 'name' | 'label' | 'jobId' | 'role'>,
) {
  const safe = (text: string) =>
    text
      .normalize('NFC')
      // oxlint-disable-next-line no-control-regex
      .replace(/[/\\:\u0000-\u001f]+/g, '-')
      .replace(/^[.\s]+|\s+$/g, '')
      .slice(0, 120) || 'Résumé'
  const group = { main: 'Mains', role: 'Roles', opportunity: 'Opportunities' }[label] ?? 'Other'
  const [root, title] = await Promise.all([exportRoot(tx), jobId ? jobTitle(tx, jobId) : ''])
  const first = label === 'opportunity' && title ? `${title} (${jobId})` : name
  const names = [
    first,
    ...[role, name, title, jobId ?? '', id.slice(0, 8)]
      .filter((each) => each && !first.includes(each))
      .map((each) => `${first} – ${each}`),
  ]
  const taken = new Set(rows.map((row) => row.exportFolder.normalize('NFC').toLowerCase()))
  const free = (path: string) => !taken.has(path.normalize('NFC').toLowerCase()) && !exported(path)
  const paths = names.map((each) => join(root, group, safe(each)))
  return paths.find(free) ?? join(root, group, safe(first).slice(0, 80) + ' – ' + randomUUID())
}

/** The folder the person named, unless something there would be overwritten. */
function chosenPlace(rows: Row[], path: string, id?: string) {
  const folder = fullPath(path)
  if (rows.some((row) => row.id !== id && row.exportFolder === folder) || exported(folder))
    throw new ConflictError('This folder already holds the PDFs of another résumé. Name another.')
  return folder
}

type Added = Omit<NewRow, 'createdMs' | 'updatedMs' | 'exportFolder'> & { exportFolder?: string }
/** Writes a row and what happened to it, once. */
async function addRow(tx: Transaction<DB>, row: Added, kind: Kind | null, at = Date.now()) {
  const exportFolder = row.exportFolder ?? (await placeFor(tx, await allRows(tx), row))
  await tx
    .insertInto('jobApplierResumes')
    .values({ ...row, exportFolder, createdMs: at, updatedMs: at })
    .execute()
  if (kind)
    await tx
      .insertInto('jobApplierResumeEvents')
      .values({
        eventKey: kind + ':' + row.id,
        kind,
        resumeId: row.id,
        otherId: row.parentId ?? null,
        atMs: at,
      })
      .execute()
}
const add = (db: Db, row: Added, kind: Kind) =>
  db.transaction().execute((tx) => addRow(tx, row, kind))

/**
 * The main résumés whose folder for PDFs still has a name that no longer fits. A folder that holds
 * a PDF keeps its name, so that no file of the person is moved or left behind.
 */
async function misplaced(db: Db | Transaction<DB>, rows: Row[]) {
  const [root, { paper }] = await Promise.all([exportRoot(db), resumePreferences(db as Db)])
  const only = onlyOne(rows, paper)
  return (
    rows
      .filter(untouched)
      .map((row) => ({ row, name: row === only ? onlyMain : slotName(row) }))
      .filter(
        ({ row, name }) =>
          [onlyMain, slotName(row)].some(
            (each) => each !== name && row.exportFolder === join(root, 'Mains', each),
          ) && !exported(row.exportFolder),
      )
      // A size that is no longer the only one gives its folder back first.
      .sort((a, b) => Number(a.name === onlyMain) - Number(b.name === onlyMain))
  )
}

/** Adds the résumés that the editor or a workflow made since the last look. */
async function sync(db: Db): Promise<Row[]> {
  const root = rootOf()
  return db.transaction().execute(async (tx) => {
    const before = await allRows(tx)
    for (const slot of slots) {
      if (!slotInUse(root, slot)) continue
      const folder = slotFolder(root, slot)
      if (before.some((row) => row.folder === folder)) continue
      if (before.some((row) => row.id === slot)) {
        await tx.updateTable('jobApplierResumes').set({ folder }).where('id', '=', slot).execute()
        continue
      }
      const region = slot === 'us' ? slot : 'eu'
      const parent =
        slot === 'eu-enterprise' ? (await allRows(tx)).find((row) => row.id === 'eu') : undefined
      await addRow(
        tx,
        {
          id: slot,
          name: slotNames[slot],
          label: slot === 'eu-enterprise' ? 'role' : 'main',
          parentId: parent?.id,
          location: region.toUpperCase(),
          region,
          folder,
        },
        parent ? 'fork' : null,
      )
    }
    const known = await allRows(tx)
    for (const { jobId, region, folder, parent, forkedMs } of jobCopies(root)) {
      if (known.some((row) => row.folder === folder)) continue
      const from = known.find((row) => row.folder === parent)
      await addRow(
        tx,
        {
          id: randomUUID(),
          jobId,
          region,
          folder,
          label: 'opportunity',
          parentId: from?.id,
          name: await jobName(tx, jobId, from ?? { location: '', region }),
        },
        'fork',
        forkedMs ?? undefined,
      )
    }
    let rows = await allRows(tx)
    const first = rows.find((row) => row.id === 'us' && row.label === 'main')
    const start = first ?? rows.find((row) => row.label === 'main')
    if (start && !rows.some((row) => row.isDefault)) {
      await tx
        .updateTable('jobApplierResumes')
        .set({ isDefault: 1 })
        .where('id', '=', start.id)
        .execute()
      rows = await allRows(tx)
    }
    for (const { row, name } of await misplaced(tx, rows)) {
      const exportFolder = await placeFor(tx, rows, { ...row, name })
      await tx
        .updateTable('jobApplierResumes')
        .set({ exportFolder })
        .where('id', '=', row.id)
        .execute()
      rows = await allRows(tx)
    }
    return rows
  })
}

/** The tree for a reader, who waits for a change in progress only when a row is missing. */
async function current(db: Db): Promise<Row[]> {
  const root = rootOf()
  const rows = await allRows(db)
  const known = new Set(rows.map((row) => row.folder))
  const complete =
    slots.every((slot) => !slotInUse(root, slot) || known.has(slotFolder(root, slot))) &&
    jobCopies(root).every(({ folder }) => known.has(folder)) &&
    (rows.some((row) => row.isDefault) || !rows.some((row) => row.label === 'main')) &&
    !(await misplaced(db, rows)).length
  return complete ? rows : alone(() => sync(db))
}

const bucket = 'files'
/** Its text as it is now, or null when there is none. */
async function draftOf(content: Content, row: Row): Promise<Draft | null> {
  const root = rootOf()
  if (row.fileKey) {
    const stored = await content.listFilesByPrefix(bucket, row.fileKey)
    if (!stored.includes(row.fileKey)) return null
    const file = await content.readFileAsBuffer({ bucket, key: row.fileKey })
    const { template, raw } = JSON.parse(file.toString('utf8')) as Draft
    return { template, raw, fields: JSON.parse(raw) as Draft['fields'] }
  }
  const slot = slotOf(row)
  if (slot) return editorSnapshot(slot, root)
  return row.jobId && inJob(row) && hasCopy(root, row.region, row.jobId)
    ? editorSnapshot(row.region, root, row.jobId)
    : null
}
async function store(content: Content, { template, raw }: Omit<Draft, 'fields'>) {
  const key = `resume-tree/${randomUUID()}.json`
  const stream = Readable.from([Buffer.from(JSON.stringify({ template, raw }))])
  if (!(await content.writeFile({ bucket, key, stream })))
    throw new ConflictError('The résumé could not be stored. Try again.')
  return key
}

async function view(
  content: Content,
  row: Row,
  names: Map<string, string>,
): Promise<z.infer<typeof ResumeNode>> {
  const draft = await draftOf(content, row)
  const file = (name: string) => {
    const path = join(row.exportFolder, name)
    return { path, exists: pathExists(path) }
  }
  return {
    id: row.id,
    name: row.name,
    displayName: names.get(row.id) ?? row.name,
    label: row.label,
    parent: row.parentId,
    jobId: row.jobId,
    region: row.region === 'eu' ? 'EU' : 'US',
    isDefault: !!row.isDefault,
    location: row.location,
    role: row.role,
    industry: row.industry,
    headline: row.headline,
    description: row.description,
    placeholder: draft ? hasPrompts(draft.fields) : !!row.placeholder,
    editable: !!draft,
    inEditor: !!draft && (!!slotOf(row) || inJob(row) || !row.jobId),
    exportFolder: row.exportFolder,
    pdf: file(resumePdf),
    letterPdf: row.jobId ? file(letterPdf) : null,
    createdAt: row.createdMs,
    updatedAt: row.updatedMs,
  }
}
const viewOf = async ({ kysely, content }: Services, id: string) => {
  const all = await allRows(kysely)
  const seen = shown(all, await paperOf(kysely))
  const rows = seen.some((row) => row.id === id) ? seen : all
  return view(content, find(rows, id), await displayNames(kysely, all))
}

export async function listResumes({
  kysely: db,
  content,
}: Services): Promise<z.infer<typeof ResumeTree>> {
  const all = await current(db)
  const rows = shown(all, await paperOf(db))
  const below = (parent: string | null): Row[] =>
    rows
      .filter((row) => row.parentId === parent)
      .sort((a, b) => b.isDefault - a.isDefault)
      .flatMap((row) => [row, ...below(row.id)])
  const names = await displayNames(db, all)
  const resumes = await Promise.all(below(null).map((row) => view(content, row, names)))
  // The text is edited elsewhere, so the saved flag follows it.
  for (const placeholder of [0, 1]) {
    const stale = resumes
      .filter((each) => Number(each.placeholder) === placeholder)
      .map((each) => each.id)
      .filter((id) => find(rows, id).placeholder !== placeholder)
    if (stale.length)
      await db
        .updateTable('jobApplierResumes')
        .set({ placeholder })
        .where('id', 'in', stale)
        .execute()
  }
  return { resumes, folder: await exportRoot(db), guide: resumeTreeGuide }
}

const isOpen = (db: Db, jobId: string) =>
  assertOpen(db, jobId).then(
    () => true,
    (error: unknown) => {
      if (error instanceof ConflictError) return false
      throw error
    },
  )
type Place = { folder: string | null; fileKey: string | null }
/**
 * Keeps a new résumé's text: where the editor and the application find a job's own copy, if that
 * place is free, or else in content storage.
 */
async function place(
  { kysely, content }: Services,
  { region, jobId }: Pick<Row, 'region' | 'jobId'>,
  draft: Draft,
  parent?: Pick<Row, 'id'>,
): Promise<Place> {
  if (!jobId || hasCopy(rootOf(), region, jobId) || !(await isOpen(kysely, jobId)))
    return { folder: null, fileKey: await store(content, draft) }
  await editApplication(kysely, jobId, async () =>
    forkForJob(rootOf(), region, jobId, draft, parent?.id === 'eu-enterprise'),
  )
  return { folder: jobFolder(region, jobId), fileKey: null }
}

/**
 * The text that a job's résumé is generated from, when the editor has no place of its own for the
 * résumé it was forked from.
 */
export async function treeParent({ kysely, content }: Services, jobId: string, region: Paper) {
  const parent = await kysely
    .selectFrom('jobApplierResumes as fork')
    .innerJoin('jobApplierResumes as parent', 'parent.id', 'fork.parentId')
    .selectAll('parent')
    .where('fork.folder', '=', jobFolder(region, jobId))
    .executeTakeFirst()
  return parent && !slotOf(parent) ? draftOf(content, parent) : null
}

export const updateResume = (services: Services, input: z.infer<typeof UpdateResumeInput>) =>
  alone(async () => {
    const { kysely: db, content } = services
    const root = rootOf()
    const rows = await sync(db)
    const row = find(rows, input.resume)
    const label = input.label ?? (input.isDefault ? 'main' : row.label)
    if (label === 'main' && input.parent)
      throw new BadRequestError('A main résumé has no parent. Choose another label or no parent.')
    if (input.isDefault && label !== 'main')
      throw new BadRequestError('Only a main résumé can be the default one.')
    const parentId =
      label === 'main' ? null : input.parent === undefined ? row.parentId : input.parent
    for (let up = parentId; up; up = find(rows, up).parentId)
      if (up === row.id) throw new ConflictError('A résumé cannot be forked from its own fork.')
    const jobId = input.jobId === undefined ? row.jobId : input.jobId
    const exportFolder =
      input.exportFolder && fullPath(input.exportFolder) !== row.exportFolder
        ? chosenPlace(rows, input.exportFolder, row.id)
        : row.exportFolder
    let at: Place = { folder: row.folder, fileKey: row.fileKey }
    const draft = jobId !== row.jobId && !slotOf(row) ? await draftOf(content, row) : null
    if (draft) {
      // What was sent with an application stays with it.
      if (row.jobId && inJob(row)) await assertOpen(db, row.jobId)
      at = await place(services, { region: row.region, jobId }, draft, { id: parentId ?? '' })
    }
    const isDefault = Number(input.isDefault ?? (label === 'main' && !!row.isDefault))
    const { name = row.name, description, location, role, industry } = input
    await db.transaction().execute(async (tx) => {
      if (isDefault)
        await tx
          .updateTable('jobApplierResumes')
          .set({ isDefault: 0 })
          .where('isDefault', '=', 1)
          .execute()
      await tx
        .updateTable('jobApplierResumes')
        .set({
          name,
          label,
          parentId,
          jobId,
          isDefault,
          exportFolder,
          ...at,
          ...(description !== undefined && { description }),
          ...(location !== undefined && { location }),
          ...(role !== undefined && { role }),
          ...(industry !== undefined && { industry }),
          updatedMs: Date.now(),
        })
        .where('id', '=', row.id)
        .execute()
    })
    if (exportFolder !== row.exportFolder)
      for (const file of [resumePdf, letterPdf])
        // Copied, so that nothing in the person's folders goes away by itself.
        if (pathExists(join(row.exportFolder, file)) && !previewMode())
          writePrivate(join(exportFolder, file), readPrivate(join(row.exportFolder, file)))
    if (draft && row.jobId && inJob(row)) retireJobCopy(root, row.region, row.jobId)
    if (draft && row.fileKey) await content.deleteFile({ bucket, key: row.fileKey })
    if (!draft && jobId && inJob(row) && parentId !== row.parentId)
      setEnterpriseParent(root, row.region, jobId, parentId === 'eu-enterprise')
    return viewOf(services, row.id)
  })

/** The résumés for a kind of role that the editor opens, each with what it was forked from. */
export async function editableForks(db: Db) {
  const { forks, names, rows } = await mainsAndForks(db)
  const above = (row: Row): string[] => {
    const parent = rows.find(({ id }) => id === row.parentId)
    return parent ? [...above(parent), names.get(parent.id) ?? parent.name] : []
  }
  return forks.map(({ row }) => ({
    id: row.id,
    name: names.get(row.id) ?? row.name,
    region: row.region,
    parents: above(row),
  }))
}

type ForkEdit = { changes: Record<string, string[]>; expectedVersion?: string }
/**
 * Opens a résumé that belongs to no job in the editor, and saves what is changed there. Only its
 * own text changes: its parent and the résumés made from it have theirs.
 */
export async function openFork(services: Services, id: string, edit?: ForkEdit) {
  const { kysely: db, content } = services
  const open = async (): Promise<z.infer<typeof ResumeData>> => {
    const row = find(edit ? await allRows(db) : await current(db), id)
    const slot = slotOf(row)
    if (slot) return editResume(slot, edit?.changes, rootOf(), undefined, edit?.expectedVersion)
    if (row.jobId) throw new ConflictError('This résumé belongs to a job. Open that job instead.')
    const draft = await draftOf(content, row)
    if (!draft) throw new ConflictError('The app has no text of this résumé.')
    const { template, fields } = draft
    let version = digest(draft.raw)
    let conflicts: string[] = []
    if (edit) {
      if (edit.expectedVersion && edit.expectedVersion !== version)
        throw new ConflictError('The saved résumé has changed. Open it again.')
      const { changed, ...found } = applyChanges(template, fields, edit.changes)
      conflicts = found.conflicts
      if (changed) {
        const raw = JSON.stringify(fields, null, 2)
        const fileKey = await store(content, { template, raw })
        await db
          .updateTable('jobApplierResumes')
          .set({ fileKey, updatedMs: Date.now() })
          .where('id', '=', id)
          .execute()
        if (row.fileKey) await content.deleteFile({ bucket, key: row.fileKey })
        version = digest(raw)
      }
    }
    return { fields, version, conflicts, html: renderDraft(template, fields), branched: false }
  }
  return edit ? alone(open) : open()
}

/** The main résumé for a job: the one for its place, or the default when that fits or is unclear. */
function mainFor(rows: Row[], jobId?: string) {
  const mains = rows.filter((row) => row.label === 'main' && (!!row.fileKey || !!slotOf(row)))
  const start = mains.find((row) => row.isDefault) ?? mains.at(0)
  const job = jobId ? loadCatalog()[jobId] : undefined
  const place = job && defaultRegion(job).toLowerCase()
  const main =
    !place || start?.region === place ? start : (mains.find((row) => row.region === place) ?? start)
  if (!main) throw new ConflictError('There is no main résumé with text yet. Set one up first.')
  return main
}

/** The main résumé above a fork, or undefined when it hangs on none. */
function mainAbove(rows: Row[], row: Row): Row | undefined {
  if (row.label === 'main') return row
  const parent = rows.find(({ id }) => id === row.parentId)
  return parent && mainAbove(rows, parent)
}
/** A fork that hangs on no main belongs to the first one of its own region. */
const belongsTo = (rows: Row[], mains: Row[], row: Row) =>
  (mainAbove(rows, row) ?? mains.find(({ region }) => region === row.region))?.id
const isRoleFork = (row: Row) => row.label === 'role' && !row.jobId && withText(row)

/** The main résumés a person sees, the default one first, and each role fork with its main. */
export async function mainsAndForks(db: Db) {
  const all = await current(db)
  const rows = shown(all, await paperOf(db))
  const mains = rows
    .filter((row) => row.label === 'main' && withText(row))
    .sort((a, b) => b.isDefault - a.isDefault)
  const forks = rows
    .filter(isRoleFork)
    .map((row) => ({ row, main: belongsTo(rows, mains, row) ?? null }))
  return { rows, mains, forks, names: await displayNames(db, all) }
}

/**
 * What a job's résumé starts from when nobody names it. Its place picks the main. Below that one,
 * the branch for the job's role and most important industry goes first.
 */
async function startFor({ kysely: db, content }: Services, rows: Row[], jobId?: string) {
  const main = mainFor(rows, jobId)
  const job =
    jobId &&
    (await trackedJobs(db)
      .leftJoin('jobApplierJobScores as s', 's.jobId', 'j.jobId')
      .select(['c.industry', 'j.detailsJson', 's.factorsJson'])
      .where('j.jobId', '=', jobId)
      .executeTakeFirst())
  if (!job) return { parent: main, main }
  const [targets, paper] = await Promise.all([readTargets(db), paperOf(db)])
  const role = roleOf(job.title, targets.roles)
  if (role === otherRole) return { parent: main, main }
  const details = JSON.parse(job.detailsJson) as { industry?: string }
  // The assistant that scored the job knows its industry by meaning. Until then its words count.
  const judged = JudgedScores.safeParse(JSON.parse(job.factorsJson ?? 'null')).data?.industryTarget
  const industries = [
    ...(judged ? [judged] : []),
    ...industriesOf(
      [job.industry, details.industry].filter(Boolean).join(', '),
      targets.industries,
    ),
  ]
  // The only main résumé in two paper sizes is one, so what hangs on either size belongs to it.
  const only = !!onlyOne(rows, paper)
  const mains = rows.filter((row) => row.label === 'main' && withText(row))
  const forks = rows.filter(
    (row) => isRoleFork(row) && (only || belongsTo(rows, mains, row) === main.id),
  )
  for (const industry of industries)
    for (const fork of forks)
      if (covers(fork, { role, industry }, targets) && (await draftOf(content, fork)))
        return { parent: fork, main }
  return { parent: main, main }
}

/**
 * Gives a job that has no copy of its own one from the branch that fits it, before its first text
 * is written. Without such a branch the editor starts from the main résumé by itself.
 */
export async function startFromBranch(services: Services, jobId: string, region: Paper) {
  if (branches(rootOf(), jobId).length) return false
  const { parent, main } = await startFor(services, await current(services.kysely), jobId)
  if (parent === main || main.region !== region) return false
  await forkResume(services, { jobId })
  return true
}

export const forkResume = (
  services: Services,
  input: z.infer<typeof ForkResumeInput>,
): Promise<z.infer<typeof ForkResumeOutput>> =>
  alone(async () => {
    const { kysely: db, content } = services
    const { jobId, paper, description, location, role, industry } = input
    if (jobId && !(await trackedJob(db, jobId))) throw noSuchJob()
    const rows = await sync(db)
    const named = input.parent ? find(rows, input.parent) : undefined
    // The only main résumé stands for both paper sizes, and so does a branch of it. The job's place
    // picks between them.
    const sole = jobId ? onlyOne(rows, await paperOf(db)) : undefined
    const start = named ? null : await startFor(services, rows, jobId)
    const main = start?.main ?? (sole ? mainFor(rows, jobId) : undefined)
    const parent = start?.parent ?? (named === sole && main ? main : named!)
    const label = input.label ?? (jobId ? 'opportunity' : 'role')
    if (label === 'main')
      throw new BadRequestError('Fork it first, then call setMainResume with the fork.')
    const name = input.name ?? (jobId ? await jobName(db, jobId, main ?? parent) : null)
    if (!name) throw new BadRequestError('Name the fork.')
    // The parent, name and job are what a repeated call has in common with the first. When nobody
    // named a parent, a branch made since then does not start a second one.
    const there = rows.find(
      (row) =>
        row.jobId === (jobId ?? null) &&
        ((same(row.name, name) && ((!!jobId && !named) || row.parentId === parent.id)) ||
          (!named && !input.name && inJob(row))),
    )
    if (there) return { resume: await viewOf(services, there.id), created: false }
    const draft = await draftOf(content, parent)
    if (!draft) throw new ConflictError('The résumé to fork from has no text here.')
    const own = main && madeByApp(draft.template) ? main.region : parent.region
    const region: Paper = paper ? (paper === 'a4' ? 'eu' : 'us') : own
    if (region !== parent.region) {
      if (!madeByApp(draft.template))
        throw new ConflictError('This résumé has its own page design, so its paper size is fixed.')
      draft.template = onPaper(draft.template, region)
    }
    const id = randomUUID()
    const exportFolder = input.exportFolder && chosenPlace(rows, input.exportFolder)
    const row = { id, name, label, region, jobId: jobId ?? null, parentId: parent.id }
    await add(
      db,
      {
        ...row,
        ...(await place(services, row, draft, parent)),
        description,
        role,
        industry,
        location:
          location ?? (paper || region !== parent.region ? region.toUpperCase() : parent.location),
        placeholder: Number(hasPrompts(draft.fields)),
        ...(exportFolder && { exportFolder }),
      },
      'fork',
    )
    return { resume: await viewOf(services, id), created: true }
  })

/** The slots of a résumé in the order they are printed. */
const order = ({ template, fields }: Draft) => [
  ...new Set(
    [...withBullets(template, fields).matchAll(/data-field="(t\d+(?:b\d+)?)"/g)].map(
      ([, id]) => id,
    ),
  ),
]
const templateSlots = ({ template }: Draft) => order({ template, raw: '', fields: {} }).join()

/**
 * What the fork says differently. Résumés with the same slots are compared slot by slot. Others are
 * lined up by the text they share, and lines between two shared ones are paired when both sides
 * have as many of them.
 */
export function mergeChanges(fork: Draft, into: Draft) {
  if (templateSlots(fork) === templateSlots(into)) {
    const changes = [...new Set([...order(into), ...order(fork)])]
      .map((field) => ({
        field,
        before: into.fields[field] ?? '',
        after: fork.fields[field] ?? '',
      }))
      .filter(({ before, after }) => before !== after)
    return { changes, unplaced: [] as string[] }
  }
  const [a, b] = [fork, into].map((each) => order(each).filter((id) => each.fields[id]?.trim()))
  const same = (i: number, j: number) => fork.fields[a[i]] === into.fields[b[j]]
  const longest = a.map(() => b.map(() => 0))
  const at = (i: number, j: number) => longest[i]?.[j] ?? 0
  for (let i = a.length - 1; i >= 0; i--)
    for (let j = b.length - 1; j >= 0; j--)
      longest[i][j] = same(i, j) ? at(i + 1, j + 1) + 1 : Math.max(at(i + 1, j), at(i, j + 1))
  const changes: { field: string; before: string; after: string }[] = []
  const unplaced: string[] = []
  let [i, j] = [0, 0]
  while (i < a.length || j < b.length) {
    const [fromA, fromB] = [i, j]
    while ((i < a.length || j < b.length) && !(i < a.length && j < b.length && same(i, j)))
      if (j >= b.length || (i < a.length && at(i + 1, j) >= at(i, j + 1))) i++
      else j++
    const left = a.slice(fromA, i)
    const right = b.slice(fromB, j)
    if (left.length === right.length)
      left.forEach((id, n) =>
        changes.push({
          field: right[n],
          before: into.fields[right[n]],
          after: fork.fields[id],
        }),
      )
    else unplaced.push(...left.map((id) => fork.fields[id]))
    i++
    j++
  }
  return { changes, unplaced }
}

async function planMerge(
  { kysely: db, content }: Services,
  rows: Row[],
  { resume, into, only }: z.infer<typeof PreviewMergeInput>,
) {
  const fork = find(rows, resume)
  const above: string[] = []
  for (let up = fork.parentId; up; up = find(rows, up).parentId) above.push(up)
  const target = into ? find(rows, into) : above.length ? find(rows, above[0]) : null
  if (!target || target.id === fork.id)
    throw new ConflictError('Say which other résumé the wording goes into.')
  const [from, to] = await Promise.all([draftOf(content, fork), draftOf(content, target)])
  if (!from || !to) throw new ConflictError('One of these résumés has no text here.')
  const { merges } = await db
    .selectFrom('jobApplierResumeEvents')
    .select((eb) => eb.fn.countAll<number>().as('merges'))
    .where('kind', '=', 'merge')
    .where('otherId', '=', target.id)
    .executeTakeFirstOrThrow()
  const { changes: all, unplaced } = mergeChanges(from, to)
  if (only?.some((field) => !all.some((change) => change.field === field)))
    throw new BadRequestError('`only` names a line that does not change. Preview again.')
  const changes = only ? all.filter(({ field }) => only.includes(field)) : all
  const shown = await displayNames(db, rows)
  const names = ({ id, name }: Row) => ({ id, name: shown.get(id) ?? name })
  const plan: z.infer<typeof MergePreview> = {
    resume: names(fork),
    into: names(target),
    changes,
    unplaced,
    problem: hasPrompts(from.fields)
      ? 'This fork has unresolved [[placeholders]]. Fill them in or remove them first.'
      : changes.length
        ? null
        : 'There is no wording to merge.',
    // The number of earlier merges tells a change made again later from the same call sent twice.
    preview: digest(
      JSON.stringify([fork.id, target.id, changes, digest(to.template + to.raw), Number(merges)]),
    ),
  }
  return { plan, target, to }
}

export const previewResumeMerge = async (
  services: Services,
  input: z.infer<typeof PreviewMergeInput>,
) => (await planMerge(services, await current(services.kysely), input)).plan

/** Applies exactly the preview the person saw. The preview is its key, so it is applied once. */
export const mergeResumeUp = (
  services: Services,
  input: z.infer<typeof MergeResumeInput>,
): Promise<z.infer<typeof MergeResult>> =>
  alone(async () => {
    const { kysely: db, content } = services
    const root = rootOf()
    const eventKey = 'merge:' + input.preview
    const done = await db
      .selectFrom('jobApplierResumeEvents')
      .select('eventKey')
      .where('eventKey', '=', eventKey)
      .executeTakeFirst()
    if (done) throw new ConflictError('This change was merged already. Nothing was changed again.')
    const { plan, target, to } = await planMerge(services, await sync(db), input)
    if (plan.problem) throw new ConflictError(plan.problem)
    if (plan.preview !== input.preview)
      throw new ConflictError(
        'This is not what the person saw. Preview the merge again and show it to them.',
      )
    const { changes } = plan
    const atMs = Date.now()
    const slot = slotOf(target)
    const fields = { ...to.fields }
    for (const { field, after } of changes)
      if (after || !field.includes('b')) fields[field] = after
      else delete fields[field]
    const fileKey = target.fileKey
      ? await store(content, { template: to.template, raw: JSON.stringify(fields, null, 2) })
      : null
    const record = () =>
      db.transaction().execute(async (tx) => {
        await tx
          .insertInto('jobApplierResumeEvents')
          .values({
            eventKey,
            kind: 'merge',
            resumeId: input.resume,
            otherId: target.id,
            changesJson: JSON.stringify(changes),
            atMs,
          })
          .execute()
        await tx
          .updateTable('jobApplierResumes')
          .set({ updatedMs: atMs, ...(fileKey && { fileKey }) })
          .where('id', '=', target.id)
          .execute()
        // Last, so that a refusal here leaves no trace of a merge.
        if (!fileKey)
          await editResume(
            slot ?? target.region,
            Object.fromEntries(
              changes.map(({ field, before, after }) => [field, [before, after]] as const),
            ),
            root,
            slot ? undefined : target.jobId!,
            digest(to.raw),
          )
      })
    await editApplication(db, inJob(target) ? target.jobId! : undefined, record)
    if (target.fileKey) await content.deleteFile({ bucket, key: target.fileKey })
    return { into: await viewOf(services, target.id), merged: changes.length }
  })

/** The résumé that a job's application uses, on this paper if there is one. */
function usedFor(rows: Row[], jobId: string, region: string) {
  const mine = rows.filter((row) => row.jobId === jobId && inJob(row))
  return mine.find((each) => each.region === region.toLowerCase()) ?? mine[0]
}

/** Puts a PDF the app just made into the person's folder of that job's résumé, if it has one. */
export async function exportPdf(
  db: Db,
  jobId: string,
  region: string,
  pdf: string,
  name: typeof resumePdf | typeof letterPdf,
) {
  if (previewMode()) return
  const row = usedFor(await current(db), jobId, region)
  if (row && (name === letterPdf || row.region === region.toLowerCase()))
    writePrivate(join(row.exportFolder, name), readPrivate(pdf))
}

/** A résumé's text from the editor, as it goes to the printer. */
const editedPage = (region: 'EU' | 'US', html: string) =>
  ({
    region,
    release: { region, html_sha256: '', sha256: '' },
    html,
    changes: {},
    original: '',
    edited: { name: load(html)('h1').first().text() },
  }) satisfies Parameters<typeof buildResume>[0]
/** A main résumé that does not fit its page is printed over more pages. */
const tooLong = (error: unknown) =>
  error instanceof Error && /overflows|exceeds/.test(error.message)

/** The PDF that an export of the saved text would make now. It writes and records nothing. */
export async function previewResumePdf(
  services: Services,
  { region, jobId, fork, fields }: z.infer<typeof PreviewResumeInput>,
) {
  const paper = region === 'us' ? 'US' : 'EU'
  const saved = fork
    ? await openFork(services, fork)
    : await editResume(region, undefined, undefined, jobId)
  const ids = new Set([...Object.keys(saved.fields), ...Object.keys(fields)])
  if ([...ids].some((id) => saved.fields[id] !== fields[id]))
    throw new ConflictError('The saved résumé has changed. Open it again.')
  if (jobId) {
    const paths = jobApplierPaths()
    return (await printedResume(assembleResume(paper, tailoringOf(jobId, paths), paths, jobId))).pdf
  }
  const { html } = saved
  const print = async (page: string) => (await printedResume(editedPage(paper, page))).pdf
  return print(html).catch((error: unknown) => {
    if (!fork && !flows(html) && tooLong(error)) return print(flowing(html))
    throw error
  })
}

type Exported = z.infer<typeof ResumePdf>
// Whoever calls a tool waits ten seconds for it, so what is left then is made by the next call.
const exportMs = 5_000
const printers = 4

/**
 * Prints a résumé's text as it is now and puts that into the person's folder. What was printed is
 * kept in the app's own folder by its text, so a repeated export prints only what changed. A main
 * résumé is never refused for its length: it runs over pages, and the note says so.
 */
async function exportOne(
  content: Content,
  row: Row,
  late: boolean,
  maxPages: number | null,
): Promise<Pick<Exported, 'state' | 'note'>> {
  const path = join(row.exportFolder, resumePdf)
  if (previewMode()) return { state: 'skipped', note: 'A preview copy exports nothing.' }
  try {
    const draft = await draftOf(content, row)
    if (!draft || !Object.values(draft.fields).some((text) => text.trim()))
      return pathExists(path)
        ? { state: 'kept', note: 'The app has no text of it, only this PDF.' }
        : { state: 'skipped', note: 'The app has no text of it to make a PDF from.' }
    const html = renderDraft(draft.template, draft.fields)
    const region = row.region === 'eu' ? 'EU' : 'US'
    const toPrint = (html: string) => {
      const page = editedPage(region, html)
      const folder = join(
        jobApplierPaths().applier,
        'resume-tree',
        row.id,
        digest(html).slice(0, 12),
      )
      return {
        path: join(folder, resumeFileStem(page) + '.pdf'),
        print: () => buildResume(page, folder),
      }
    }
    const main = row.label === 'main'
    const own = toPrint(html)
    const longer = main && !flows(html) ? toPrint(flowing(html)) : null
    let printed = [own, longer].find((each) => each && pathExists(each.path))?.path
    if (!printed) {
      if (late) return { state: 'pending', note: 'Not made yet. Call exportResumePdfs to go on.' }
      printed = await own.print().catch((error: unknown) => {
        if (longer && tooLong(error)) return longer.print()
        throw error
      })
    }
    const pdf = readPrivate(printed)
    const pages = pageCount(pdf)
    const limit = maxPages ?? (longer ? 1 : null)
    const note =
      [
        hasPrompts(draft.fields) &&
          'It has unresolved [[placeholders]], so it is not ready to send.',
        main &&
          limit &&
          pages > limit &&
          `It runs to ${pages} pages, because its text does not fit ${limit === 1 ? 'one page' : `${limit} pages`}.`,
      ]
        .filter(Boolean)
        .join(' ') || null
    if (pathExists(path) && readPrivate(path).equals(pdf)) return { state: 'kept', note }
    writePrivate(path, pdf)
    return { state: 'written', note }
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    return {
      state: 'skipped',
      note: `The PDF of this ${row.label} résumé could not be made: ${reason}`,
    }
  }
}

/** Says that the PDF has the text from before a proposal that is written or being written. */
async function proposalNote(services: { kysely: Db } & Workflows, row: Row) {
  if (!row.jobId || !inJob(row)) return null
  const region = row.region === 'eu' ? 'EU' : 'US'
  const proposal = await documentProposal(services, { id: row.jobId, document: 'resume', region })
  return proposal?.state === 'waiting' || proposal?.state === 'generating'
    ? 'This PDF has the text without its proposal. ' + nextForProposal(proposal)
    : null
}

async function exportRows(
  { kysely: db, content, workflowService }: Services & Workflows,
  rows: Row[],
  all: Row[],
) {
  const [names, { maxPages }] = await Promise.all([displayNames(db, all), resumePreferences(db)])
  const pdfs: Exported[] = []
  const until = Date.now() + exportMs
  for (let i = 0; i < rows.length; i += printers) {
    const late = i > 0 && Date.now() > until
    const made = rows.slice(i, i + printers).map(async (row) => {
      const { state, note } = await exportOne(content, row, late, maxPages)
      const waits = await proposalNote({ kysely: db, workflowService }, row)
      return {
        id: row.id,
        name: names.get(row.id) ?? row.name,
        path: join(row.exportFolder, resumePdf),
        state,
        note: [note, waits].filter(Boolean).join(' ') || null,
      }
    })
    pdfs.push(...(await Promise.all(made)))
  }
  return pdfs
}

/** Brings the PDF of one résumé, or of all of them, up to date with its text. */
export async function exportResumePdfs(
  services: Services & Workflows,
  resume?: string,
): Promise<z.infer<typeof ExportResumePdfsOutput>> {
  const all = await current(services.kysely)
  const rows = resume ? [find(all, resume)] : shown(all, await paperOf(services.kysely))
  return { pdfs: await exportRows(services, rows, all) }
}

/** Puts the PDF of a job's saved cover letter beside its résumé, and makes it first if needed. */
export async function exportLetterPdf(
  { kysely: db, workflowService }: { kysely: Db } & Workflows,
  jobId: string,
): Promise<z.infer<typeof ExportLetterPdfOutput>> {
  if (!(await trackedJob(db, jobId))) throw noSuchJob()
  const { current: letter, version } = readDraft(jobId, jobApplierPaths())
  const proposals = await documentProposals({ kysely: db, workflowService }, jobId, 'letter')
  if (!letter?.text.trim())
    throw new ConflictError(
      nextForProposal(mostUrgent(proposals)) ??
        (proposals.length
          ? 'The person said no to the last cover letter for this job, and no other one is saved. Ask what they want changed, read readLetterOutline, then call startDocumentGeneration for a new one.'
          : 'This job has no cover letter yet. Read readLetterOutline, then call startDocumentGeneration.'),
    )
  const newer = proposals.filter(({ state }) => state === 'waiting' || state === 'generating')
  const row = usedFor(await current(db), jobId, letter.region)
  if (!row)
    throw new ConflictError(
      'This job has no résumé folder yet. Call forkResume with this jobId first.',
    )
  const path = join(row.exportFolder, letterPdf)
  if (previewMode()) return { path, state: 'skipped', note: 'A preview copy exports nothing.' }
  try {
    // The person asked for it, so it does not wait for the letter step to be checked.
    await syncLetterPdf(jobId, version, async () => true)
    const made = finishedLetterPdf(jobId)
    if (!made) return { path, state: 'skipped', note: 'The letter just changed. Call this again.' }
    const pdf = readPrivate(made.pdf)
    const note =
      [
        hasPrompts({ letter: letter.text }) &&
          'It has unresolved [[placeholders]], so it is not ready to send.',
        newer.length &&
          'This PDF has the saved letter, without the newer one. ' +
            nextForProposal(mostUrgent(newer)),
      ]
        .filter(Boolean)
        .join(' ') || null
    if (pathExists(path) && readPrivate(path).equals(pdf)) return { path, state: 'kept', note }
    writePrivate(path, pdf)
    return { path, state: 'written', note }
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    return { path, state: 'skipped', note: `Its PDF could not be made: ${reason}` }
  }
}

const maxBytes = 10 * 1024 * 1024
async function readListed(path: string, type: RegExp) {
  const file = type.test(path) ? await readPersonalFile(path, homeFolder(), maxBytes) : null
  if (!file) throw new BadRequestError(`This file cannot be read: ${path}`)
  return file
}
async function readPdf(path: string) {
  const file = await readListed(path, /\.pdf$/i)
  if (!file.subarray(0, 1024).includes('%PDF-'))
    throw new BadRequestError(`This is not a readable PDF: ${path}`)
  return file
}
function parsed<T>(schema: z.ZodType<T>, file: Buffer, path: string): T {
  try {
    return schema.parse(JSON.parse(file.toString('utf8')))
  } catch {
    throw new BadRequestError(`This file does not have the expected form: ${path}`)
  }
}

/** Reads the whole handoff before anything is written, with every parent before its forks. */
async function readHandoff(path: string, rows: Row[]) {
  const listed = parsed(ResumeHandoff, await readListed(path, /\.json$/i), path)
  const entries = await Promise.all(
    listed.editable.map(async (entry) => {
      const [draft, page] = await Promise.all([
        readListed(entry.draft, /\.json$/i),
        readListed(entry.template, /\.html$/i),
      ])
      const fields = parsed(HandoffDraft, draft, entry.draft)
      const template = page.toString('utf8')
      const found = [...template.matchAll(/data-field="([^"]*)"/g)].map(([, id]) => id)
      if (!found.length || found.some((id) => !Object.hasOwn(fields, id)))
        throw new BadRequestError(`This template does not fit its draft: ${entry.template}`)
      if (/<(?:script|iframe|object|embed)\b/i.test(template))
        throw new BadRequestError(`This template holds more than a page: ${entry.template}`)
      const label = entry.job_id ? 'opportunity' : entry.parent ? 'role' : 'main'
      const text = { template, fields, raw: JSON.stringify(fields, null, 2) }
      return { ...entry, label, text }
    }),
  )
  const sorted: typeof entries = []
  for (let left = entries; left.length;) {
    const next = left.filter(
      ({ parent }) =>
        !parent ||
        (!left.some((each) => same(each.name, parent)) &&
          [...rows, ...sorted].some((each) => same(each.name, parent))),
    )
    if (!next.length) throw new BadRequestError(`The parent of ${left[0].name} is not listed.`)
    sorted.push(...next)
    left = left.filter((entry) => !next.includes(entry))
  }
  const snapshots = await Promise.all(
    listed.snapshot_only.map(async (each) => ({ ...each, file: await readPdf(each.pdf) })),
  )
  return { entries: sorted, snapshots }
}

/**
 * Loads résumés made elsewhere into the app. One that is there already, by name and job, keeps its
 * text, so this can be repeated.
 */
export async function importResumes(
  services: Services,
  path: string,
): Promise<z.infer<typeof ImportResumesOutput>> {
  const { listed, copied, ...report } = await loadHandoff(services, path)
  const all = await allRows(services.kysely)
  const rows = all.filter((row) => listed.has(row.id))
  // Printing takes a while, so nobody waits for the tree meanwhile.
  const pdfs = await exportRows(services, rows, all)
  return {
    ...report,
    pdfs: pdfs.map((pdf) => (copied.has(pdf.id) ? { ...pdf, state: 'written' } : pdf)),
  }
}

const loadHandoff = (services: Services, path: string) =>
  alone(async () => {
    const { kysely: db, content } = services
    const root = rootOf()
    let rows = await sync(db)
    const { entries, snapshots } = await readHandoff(path, rows)
    const report: Omit<z.infer<typeof ImportResumesOutput>, 'pdfs'> = { added: [], kept: [] }
    const listed = new Set<string>()
    const copied = new Set<string>()
    // Only for one without text. Any other PDF is printed from the text, which may differ from it.
    const keepPdf = async (row: Row, pdf: Buffer) => {
      listed.add(row.id)
      const file = join(row.exportFolder, resumePdf)
      if (previewMode() || pathExists(file) || (await draftOf(content, row))) return
      writePrivate(file, pdf)
      copied.add(row.id)
    }
    // The main résumé the app made from the person's own file keeps its place in the editor.
    const ownMain = (['us', 'eu'] as const).some((region) => hasMadeEditor(region, root))
    for (const { name, label, text, job_id: jobId, ...entry } of entries) {
      const parent = entry.parent
        ? (rows.find((row) => same(row.name, entry.parent!) && !row.jobId) ??
          rows.find((row) => same(row.name, entry.parent!)))
        : undefined
      const region: Paper =
        parent?.region ??
        (/\b(us|eu)\b/i.exec(name)?.[1].toLowerCase() as Paper | undefined) ??
        (/@page\s*\{[^}]*\ba4\b/i.test(text.template) ? 'eu' : 'us')
      const there =
        rows.find((row) => same(row.name, name) && row.jobId === jobId) ??
        // One that the app named itself, and not another one of this file for the same job.
        (jobId
          ? rows.find(
              (row) =>
                row.folder === jobFolder(region, jobId) &&
                !entries.some((each) => each.job_id === jobId && same(each.name, row.name)),
            )
          : undefined)
      if (there) {
        const saved = (await draftOf(content, there))?.fields ?? {}
        report.kept.push({ name, differs: fingerprint(saved) !== fingerprint(text.fields) })
        await db
          .updateTable('jobApplierResumes')
          .set({
            name,
            headline: there.headline || entry.headline,
            description: there.description || entry.description,
          })
          .where('id', '=', there.id)
          .execute()
        listed.add(there.id)
        continue
      }
      const wanted =
        label === 'main'
          ? region
          : label === 'role' &&
              region === 'eu' &&
              basename(dirname(entry.draft)) === 'eu-enterprise'
            ? 'eu-enterprise'
            : null
      // The places the editor opens are filled first, when nobody uses them.
      const free = wanted && !ownMain && !slotInUse(root, wanted)
      const slot = free && !rows.some((row) => row.id === wanted) ? wanted : null
      const id = slot ?? randomUUID()
      if (slot) await replaceMain(slot, text, root)
      await add(
        db,
        {
          id,
          name,
          label,
          region,
          jobId,
          ...(slot
            ? { folder: slotFolder(root, slot) }
            : await place(services, { region, jobId }, text, parent)),
          parentId: parent?.id ?? null,
          location: parent?.location || region.toUpperCase(),
          headline: entry.headline,
          description: entry.description,
          placeholder: Number(hasPrompts(text.fields)),
        },
        'import',
      )
      report.added.push(name)
      rows = await allRows(db)
      listed.add(id)
    }
    rows = await sync(db)
    for (const { job_id: jobId, name, pdf, file } of snapshots) {
      const there = rows.find((row) => row.jobId === jobId && same(row.name, name))
      if (there) {
        report.kept.push({ name, differs: false })
        await keepPdf(there, file)
        continue
      }
      // The app's own PDFs end in the region they were made for.
      const region = /-EU\.pdf$/i.test(pdf) ? 'eu' : 'us'
      const parent = rows.find((row) => row.label === 'main' && row.region === region)
      const id = randomUUID()
      const row = { id, name, jobId, region, label: 'opportunity', parentId: parent?.id } as const
      await add(db, { ...row, location: region.toUpperCase() }, 'import')
      report.added.push(name)
      rows = await allRows(db)
      await keepPdf(find(rows, id), file)
    }
    return { ...report, listed, copied }
  })
