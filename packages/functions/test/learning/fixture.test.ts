// Shared by the learning tests; it has none of its own. Synthetic résumés in a temporary folder and
// a database with every migration.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { TestContext } from 'node:test'
import type { Proposal } from '../../src/job-applier/outline.schemas.js'
import type { z } from 'zod'
import { resume } from '../../src/job-applier/drafts.js'
import { jobApplierPaths, writeJson, writePrivate } from '../../src/job-applier/storage.js'
import { recordEdit, recordSuggestions } from '../../src/learning/learning-store.js'
import type { DecisionDetails } from '../../src/learning/learning.schemas.js'
import { saveJobSearch } from '../../src/job-applier/onboarding.js'
import { freshDatabase as database } from '../lib/fixtures/synthetic.js'

export const template =
  '<main class="page"><header><span data-field="t1"></span><div class="headline"><span data-field="t2"></span></div></header>' +
  '<p><span data-field="t3"></span></p>' +
  '<article><h3><span data-field="t4"></span></h3><ul><li><span data-field="t5"></span></li><li><span data-field="t6"></span></li></ul></article></main>'
export const fields = {
  t1: 'Synthetic Person',
  t2: 'Builder of tools',
  t3: 'Makes useful things for small teams.',
  t4: 'Zorblatt GmbH',
  t5: 'Ran the workshop programme.',
  t6: 'Wrote the handbook.',
}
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

export async function setup(t: TestContext) {
  const paths = jobApplierPaths(mkdtempSync(join(tmpdir(), 'learning-')))
  const before = process.env.JOB_APPLIER_ROOT
  process.env.JOB_APPLIER_ROOT = paths.root
  const db = await database()
  await saveJobSearch(db, { roles: ['Registered Nurse', 'School Nurse', 'Nurse Educator'] })
  t.after(async () => {
    await db.destroy()
    if (before === undefined) delete process.env.JOB_APPLIER_ROOT
    else process.env.JOB_APPLIER_ROOT = before
    rmSync(paths.root, { recursive: true, force: true })
  })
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
