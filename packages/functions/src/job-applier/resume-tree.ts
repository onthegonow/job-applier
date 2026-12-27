import { randomUUID } from 'node:crypto'
import { Readable } from 'node:stream'
import type { ContentService } from '@pikku/core/services'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import { load } from 'cheerio'
import type { Insertable, Kysely, Selectable, Transaction } from 'kysely'
import type { z } from 'zod'
import type { DB } from '#job-db/schema.gen.js'
import { BadRequestError, ConflictError, NotFoundError } from '#pikku/error'
import { previewMode } from '../lib/preview.js'
import { appName } from '../providers/adapters/plugin-files.js'
import { homeFolder } from '../providers/detect.js'
import {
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
import { finishedLetterPdf, readDraft, syncLetterPdf } from './letters.js'
import { resumeTreeGuide } from './onboarding-guide.js'
import { resumePreferences } from './resume-reading.js'
import { buildResume, resumeFileStem } from './resumes.js'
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
type Services = { kysely: Db; content: Content }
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
/** The one main résumé of a person who has no other and named no market for it. */
const onlyMain = 'Main résumé'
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

/**
 * The rows with the plain name for a main résumé made from the person's file, while it is the only
 * one and they have neither renamed nor placed it. The saved name returns with a second one.
 */
function plainly(rows: Row[]) {
  const sole = soleRegion(rootOf())
  const mains = rows.filter((row) => row.label === 'main' && (!!row.fileKey || !!slotOf(row)))
  const [main] = mains
  return sole &&
    mains.length === 1 &&
    main.id === sole &&
    main.name === slotNames[sole] &&
    main.location === sole.toUpperCase()
    ? rows.map((row) => (row === main ? { ...row, name: onlyMain } : row))
    : rows
}

/**
 * What to call each résumé. Names that several share get the job's title, or else the kind of role
 * or label, then the job's ID, and at last its own ID. The saved names stay as they are.
 */
async function displayNames(db: Db, saved: Row[]) {
  const rows = plainly(saved)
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

/**
 * What the tree calls the main résumé that was made from the saved file. Until the person chose a
 * paper size it is made in both, which is still one résumé.
 */
export async function savedMainName(db: Db, paper: string | null) {
  const rows = await allRows(db)
  const names = await displayNames(db, rows)
  const used = (['us', 'eu'] as const).filter((slot) => slotInUse(rootOf(), slot))
  const untouched = rows
    .filter((row) => row.label === 'main')
    .every((row) => row.id in slotNames && row.name === slotNames[row.id as Paper])
  if (used.length > 1 && !paper && untouched) return onlyMain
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
      const only = slot === soleRegion(root) && !before.some((row) => row.label === 'main')
      await addRow(
        tx,
        {
          id: slot,
          name: slotNames[slot],
          ...(only && {
            exportFolder: await placeFor(tx, before, { id: slot, name: onlyMain, label: 'main' }),
          }),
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
    const rows = await allRows(tx)
    const first = rows.find((row) => row.id === 'us' && row.label === 'main')
    const start = first ?? rows.find((row) => row.label === 'main')
    if (!start || rows.some((row) => row.isDefault)) return rows
    await tx
      .updateTable('jobApplierResumes')
      .set({ isDefault: 1 })
      .where('id', '=', start.id)
      .execute()
    return allRows(tx)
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
    (rows.some((row) => row.isDefault) || !rows.some((row) => row.label === 'main'))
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
    headline: row.headline,
    description: row.description,
    placeholder: draft ? hasPrompts(draft.fields) : !!row.placeholder,
    editable: !!draft,
    inEditor: !!draft && (!!slotOf(row) || inJob(row)),
    exportFolder: row.exportFolder,
    pdf: file(resumePdf),
    letterPdf: row.jobId ? file(letterPdf) : null,
    createdAt: row.createdMs,
    updatedAt: row.updatedMs,
  }
}
const viewOf = async ({ kysely, content }: Services, id: string) => {
  const rows = plainly(await allRows(kysely))
  return view(content, find(rows, id), await displayNames(kysely, rows))
}

export async function listResumes({
  kysely: db,
  content,
}: Services): Promise<z.infer<typeof ResumeTree>> {
  const rows = plainly(await current(db))
  const below = (parent: string | null): Row[] =>
    rows
      .filter((row) => row.parentId === parent)
      .sort((a, b) => b.isDefault - a.isDefault)
      .flatMap((row) => [row, ...below(row.id)])
  const names = await displayNames(db, rows)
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
    const { name = row.name, description, location, role } = input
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

export const forkResume = (
  services: Services,
  input: z.infer<typeof ForkResumeInput>,
): Promise<z.infer<typeof ForkResumeOutput>> =>
  alone(async () => {
    const { kysely: db, content } = services
    const { jobId, paper, description, location, role } = input
    if (jobId && !(await trackedJob(db, jobId))) throw noSuchJob()
    const rows = await sync(db)
    const parent = input.parent ? find(rows, input.parent) : mainFor(rows, jobId)
    const label = input.label ?? (jobId ? 'opportunity' : 'role')
    if (label === 'main')
      throw new BadRequestError('Fork it first, then call setMainResume with the fork.')
    const name = input.name ?? (jobId ? await jobName(db, jobId, parent) : null)
    if (!name) throw new BadRequestError('Name the fork.')
    // The parent, name and job are what a repeated call has in common with the first.
    const there = rows.find(
      (row) => row.parentId === parent.id && same(row.name, name) && row.jobId === (jobId ?? null),
    )
    if (there) return { resume: await viewOf(services, there.id), created: false }
    const draft = await draftOf(content, parent)
    if (!draft) throw new ConflictError('The résumé to fork from has no text here.')
    const region: Paper = paper ? (paper === 'a4' ? 'eu' : 'us') : parent.region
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
        location: location ?? (paper ? region.toUpperCase() : parent.location),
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
      const page = {
        region,
        release: { region, html_sha256: '', sha256: '' },
        html,
        changes: {},
        original: '',
        edited: { name: load(html)('h1').first().text() },
      } satisfies Parameters<typeof buildResume>[0]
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
        if (longer && error instanceof Error && /overflows|exceeds/.test(error.message))
          return longer.print()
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

async function exportRows({ kysely: db, content }: Services, rows: Row[], all: Row[]) {
  const [names, { maxPages }] = await Promise.all([displayNames(db, all), resumePreferences(db)])
  const pdfs: Exported[] = []
  const until = Date.now() + exportMs
  for (let i = 0; i < rows.length; i += printers) {
    const late = i > 0 && Date.now() > until
    const made = rows.slice(i, i + printers).map(async (row) => ({
      id: row.id,
      name: names.get(row.id) ?? row.name,
      path: join(row.exportFolder, resumePdf),
      ...(await exportOne(content, row, late, maxPages)),
    }))
    pdfs.push(...(await Promise.all(made)))
  }
  return pdfs
}

/** Brings the PDF of one résumé, or of all of them, up to date with its text. */
export async function exportResumePdfs(
  services: Services,
  resume?: string,
): Promise<z.infer<typeof ExportResumePdfsOutput>> {
  const rows = await current(services.kysely)
  return { pdfs: await exportRows(services, resume ? [find(rows, resume)] : rows, rows) }
}

/** Puts the PDF of a job's saved cover letter beside its résumé, and makes it first if needed. */
export async function exportLetterPdf(
  db: Db,
  jobId: string,
): Promise<z.infer<typeof ExportLetterPdfOutput>> {
  if (!(await trackedJob(db, jobId))) throw noSuchJob()
  const { current: letter, version } = readDraft(jobId, jobApplierPaths())
  if (!letter?.text.trim())
    throw new ConflictError(
      'This job has no cover letter yet. Read readLetterOutline, then call startDocumentGeneration.',
    )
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
    const note = hasPrompts({ letter: letter.text })
      ? 'It has unresolved [[placeholders]], so it is not ready to send.'
      : null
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
