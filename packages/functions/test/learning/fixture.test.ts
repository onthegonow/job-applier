// Shared by the learning tests; it has none of its own. Synthetic résumés in a temporary folder and
// a database with every migration.
import { copyFileSync, cpSync, existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { TestContext } from 'node:test'
import type { Proposal } from '../../src/job-applier/outline.schemas.js'
import { sql } from 'kysely'
import type { z } from 'zod'
import { resume } from '../../src/job-applier/drafts.js'
import { jobApplierPaths, writeJson, writePrivate } from '../../src/job-applier/storage.js'
import { recordEdit, recordSuggestions } from '../../src/learning/learning-store.js'
import type { DecisionDetails } from '../../src/learning/learning.schemas.js'
import { saveJobSearch } from '../../src/job-applier/onboarding.js'
import { importJobs } from '../../src/job-applier/tracker.js'
import { resumeFields, resumeTemplate } from '../lib/fixtures/areas/documents.js'
import { freshDatabase, openDatabase, scratchFile } from '../lib/fixtures/synthetic.js'

export { resumeFields as fields, resumeTemplate as template }
const fields = resumeFields
const template = resumeTemplate
export const titles: Record<string, string> = {
  1: 'Registered Nurse',
  2: 'School Nurse',
  3: 'Registered Nurse',
  4: 'Nurse Educator',
  5: 'Registered Nurse',
  6: 'Registered Nurse',
  7: 'School Nurse',
}
export type Change = z.infer<typeof Proposal>['changes'][number]
type Details = z.infer<typeof DecisionDetails> & { field: string; reopen?: boolean }

const quiet = () => {}
export const logger = {
  info: quiet,
  warn: quiet,
  error: quiet,
  debug: quiet,
  trace: quiet,
} as never

type Kept = { file: string; root: string }
type Kit = ReturnType<typeof tools>
const kept = new Map<string, Promise<Kept>>()

/** The database and résumés after `build`, made once in a test file and then only copied. */
async function keep(build: (kit: Kit) => Promise<unknown>, from?: Kept): Promise<Kept> {
  const made = { file: scratchFile('.db'), root: scratchFile() }
  const kit = tools(from ? await copied(from, made) : await empty(made))
  try {
    await build(kit)
    await sql`pragma wal_checkpoint(truncate)`.execute(kit.db)
  } finally {
    await kit.db.destroy()
  }
  return made
}
const empty = async ({ file, root }: Kept) => ({
  db: await freshDatabase(file),
  paths: jobApplierPaths(root),
})
async function copied(from: Kept, { file, root }: Kept) {
  copyFileSync(from.file, file)
  cpSync(from.root, root, { recursive: true })
  const db = openDatabase(file)
  await sql`pragma synchronous=off`.execute(db)
  return { db, paths: jobApplierPaths(root) }
}

// Read once: a test that sets up twice must not go back to its first folder, which is gone by then.
const original = process.env.JOB_APPLIER_ROOT

/** The made-up résumés and jobs, as `more` left them. Work under the same name is done once. */
export async function setup(
  t: TestContext,
  more?: { name: string; build: (kit: Kit) => Promise<unknown> },
) {
  const root = mkdtempSync(join(tmpdir(), 'learning-'))
  process.env.JOB_APPLIER_ROOT = root
  const once = async (name: string, make: () => Promise<Kept>) => {
    const made = await kept.get(name)
    // The next test file in this process finds the temporary folder empty.
    if (made && existsSync(made.file)) return made
    kept.set(name, make())
    return kept.get(name)!
  }
  const first = await once('', () => keep(begin))
  const from = more ? await once(more.name, () => keep(more.build, first)) : first
  const kit = tools(await copied(from, { file: scratchFile('.db'), root }))
  t.after(async () => {
    await kit.db.destroy()
    if (original === undefined) delete process.env.JOB_APPLIER_ROOT
    else process.env.JOB_APPLIER_ROOT = original
    rmSync(root, { recursive: true, force: true })
  })
  return kit
}

async function begin({ db, paths }: Kit) {
  await saveJobSearch(db, { roles: ['Registered Nurse', 'School Nurse', 'Nurse Educator'] })
  for (const name of ['', 'us-main', 'eu-enterprise']) {
    writeJson(join(paths.local, 'cv-editor', name, 'draft.json'), fields)
    writePrivate(join(paths.local, 'cv-editor', name, 'template.html'), template)
  }
  writeJson(
    join(paths.opportunities, 'jobs.json'),
    Object.fromEntries(
      Object.entries(titles).map(([id, title]) => [
        id,
        { company: 'Example ' + id, title, url: '', versions: [], review: { market: 'US remote' } },
      ]),
    ),
  )
  await importJobs(db, paths)
}

function tools({ db, paths }: Awaited<ReturnType<typeof empty>>) {
  const change = (
    field: keyof typeof fields,
    text: string,
    extra: Partial<Change> = {},
  ): Change => ({
    field,
    text,
    original: fields[field],
    reason: 'Synthetic reason',
    requirementIds: ['one'],
    ...extra,
  })
  const suggest = (run: string, id: string, changes: Change[], region: 'US' | 'EU' = 'US') =>
    recordSuggestions(
      { kysely: db, logger },
      { id, region, title: titles[id], document: 'resume' },
      { changes, eligible: true },
      run,
      paths,
    )
  /** Saves through the real editor store, then records it as the app does. */
  async function save(
    id: string | undefined,
    next: Record<string, string>,
    run = 'manual',
    decisions: Details[] = [],
    region: 'us' | 'eu' = 'us',
    atMs = Date.now(),
  ) {
    const now = await resume(region, undefined, paths.root, id)
    const changes = Object.fromEntries(
      Object.entries(next).map(([key, text]) => [key, [now.fields[key] ?? '', text]]),
    )
    const batch = decisions.map((d) => ({ ...d, run, reopen: d.reopen ?? false }))
    await resume(region, changes, paths.root, id, now.version, undefined, undefined, batch)
    return recordEdit(db, { jobId: id, region, atMs, changes, decisions: batch }, paths)
  }
  const events = () =>
    db.selectFrom('jobApplierLearningEvents').selectAll().orderBy('eventId').execute()
  return { db, paths, change, suggest, save, events }
}
