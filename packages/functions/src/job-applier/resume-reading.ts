import type { Kysely, Transaction } from 'kysely'
import type { ContentService } from '@pikku/core/services'
import type { z } from 'zod'
import type { DB } from '#job-db/schema.gen.js'
import { BadRequestError, ConflictError, NotFoundError } from '#pikku/error'
import type { SingletonServices } from '#pikku/function'
import { goesOnByItself } from '../lib/lost-runs.js'
import { hasEnded, nextRun } from '../lib/start-once.js'
import { hasOwnTemplates, keepSizes, replaceMain } from './drafts.js'
import { checkReading, resumeBase } from './resume-base.js'
import {
  PaperSize,
  resumeApproval,
  SavedReading,
  type MainResumeReading,
  type ResumeDocument,
  type ResumePreferencesInput,
} from './resume-reading.schemas.js'
import { resumeText } from './resume-text.js'
import { jobApplierPaths } from './storage.js'

type Db = Kysely<DB>
type Runs = Pick<SingletonServices, 'kysely' | 'workflowService'>

/** Each revision is read once. Reading it again makes a new revision. */
export const readingWork = (revision: number) =>
  ({ workflow: 'prepareMainResume', key: 'resume:' + revision, again: 'never' }) as const

const rowOf = (db: Db) => db.selectFrom('jobApplierResumeReading').selectAll().executeTakeFirst()

/** Makes the saved résumé the one to read, in the transaction that saves it. */
export async function queueReading(db: Db | Transaction<DB>, note = '') {
  if (hasOwnTemplates(jobApplierPaths())) return
  const fresh = { note, dataJson: null, approvedMs: null }
  await db
    .insertInto('jobApplierResumeReading')
    .values({ id: 1, revision: 1, ...fresh })
    .onConflict((c) =>
      c.column('id').doUpdateSet((eb) => ({
        ...fresh,
        revision: eb('jobApplierResumeReading.revision', '+', 1),
      })),
    )
    .execute()
}

async function runOf({ kysely, workflowService }: Runs, revision: number) {
  if (!workflowService) return null
  const { runId } = await nextRun({ kysely, workflowService }, readingWork(revision))
  return workflowService.getRun(runId)
}

const gate = '__workflow_approval:' + resumeApproval
async function waitsAtGate(workflowService: Runs['workflowService'], runId: string) {
  const history = (await workflowService?.getRunHistory(runId)) ?? []
  return history.some((step) => step.stepName === gate && step.status === 'running')
}

/** Where the reading is. Only results are on the row; the run knows the rest. */
export async function mainResumeReading(
  services: Runs,
): Promise<z.infer<typeof MainResumeReading> & { runId: string | null }> {
  const { kysely } = services
  const [resume, row] = await Promise.all([
    kysely.selectFrom('jobApplierMainResume').select('id').executeTakeFirst(),
    rowOf(kysely),
  ])
  const at = (
    state: z.infer<typeof MainResumeReading>['state'],
    rest: { problem?: string | null; review?: z.infer<typeof SavedReading>; runId?: string } = {},
  ) => ({ state, revision: row?.revision ?? 0, problem: null, review: null, runId: null, ...rest })
  if (!resume || hasOwnTemplates(jobApplierPaths())) return at('none')
  if (!row) return at('unread')
  if (row.approvedMs) return at('ready')
  const run = await runOf(services, row.revision)
  if (!run) return at('unread')
  if (run.status === 'completed') return at('no_text', { runId: run.id })
  if (await goesOnByItself(kysely, run)) return at('reading', { runId: run.id })
  if (hasEnded(run.status))
    return at('failed', { runId: run.id, problem: run.error?.message ?? null })
  if (!row.dataJson || !(await waitsAtGate(services.workflowService, run.id)))
    return at('reading', { runId: run.id })
  return at('review', { runId: run.id, review: SavedReading.parse(JSON.parse(row.dataJson)) })
}

/** Answers the run of a revision, if it still waits for one, so that it can end. */
async function answerGate({ kysely, workflowService }: Runs, revision: number, approve: boolean) {
  const run = revision ? await runOf({ kysely, workflowService }, revision) : null
  if (run && workflowService && (await waitsAtGate(workflowService, run.id)))
    await workflowService.approveStep(run.id, resumeApproval, { approve })
}

/** Ends the run of a revision that nobody will review any more. */
export const endReview = (services: Runs, revision: number) => answerGate(services, revision, false)

export const currentRevision = async (db: Db) => (await rowOf(db))?.revision ?? 0

/** The row of this revision, or null once the résumé was replaced or is read again. */
export async function readingAt(db: Db, revision: number) {
  const row = await rowOf(db)
  return row?.revision === revision ? row : null
}

export async function mainResumeText({ kysely, content }: { kysely: Db; content: ContentService }) {
  const { fileKey } = await kysely
    .selectFrom('jobApplierMainResume')
    .select('fileKey')
    .executeTakeFirstOrThrow(() => new NotFoundError('No main résumé is saved yet.'))
  return resumeText(fileKey, await content.readFileAsBuffer({ bucket: 'files', key: fileKey }))
}

export async function saveReading(
  services: { kysely: Db; content: ContentService },
  revision: number,
  resume: ResumeDocument,
) {
  const checked = checkReading(resume, await mainResumeText(services))
  const { numUpdatedRows } = await services.kysely
    .updateTable('jobApplierResumeReading')
    .set({ dataJson: JSON.stringify(checked) })
    .where('revision', '=', revision)
    .executeTakeFirst()
  return { review: numUpdatedRows > 0n }
}

/**
 * The person's yes to exactly the revision they saw. Pikku only records an answer and lets the run
 * go on later, and until then its gate looks open. So the reading is put in use here first, and
 * whoever reads the state after this sees `ready`. The run's own step then finds it done.
 */
export async function approveReading(services: Runs, revision: number) {
  const { state, revision: current } = await mainResumeReading(services)
  if (current !== revision)
    throw new ConflictError('The résumé was read again. Look at it before you approve it.')
  if (state !== 'review' && state !== 'ready')
    throw new ConflictError('The résumé is not ready for your answer yet.')
  if (!(await applyReading(services.kysely, revision)))
    throw new ConflictError('The résumé was replaced. Look at the new reading first.')
  // Also when it was ready, in case the app stopped between these two.
  await answerGate(services, revision, true)
}

const sizes = { letter: ['us'], a4: ['eu'], both: ['us', 'eu'] } as const
/** What the person said about paper and length. Null for what they did not say. */
export async function resumePreferences(db: Db) {
  const row = await db
    .selectFrom('jobApplierMainResume')
    .select(['paper', 'maxPages'])
    .executeTakeFirst()
  return {
    paper: PaperSize.nullable().parse(row?.paper ?? null),
    maxPages: row?.maxPages ?? null,
  }
}
const chosenSizes = async (db: Db) => sizes[(await resumePreferences(db)).paper ?? 'both']

/** Saves what is given and makes the main résumé in the chosen sizes. It can be repeated. */
export async function saveResumePreferences(db: Db, input: z.infer<typeof ResumePreferencesInput>) {
  const { paper, maxPages } = input
  if (paper === undefined && maxPages === undefined)
    throw new BadRequestError('Give a paper size or a length.')
  const { numUpdatedRows } = await db
    .updateTable('jobApplierMainResume')
    .set({ ...(paper && { paper }), ...(maxPages !== undefined && { maxPages }) })
    .where('id', '=', 1)
    .executeTakeFirst()
  if (!numUpdatedRows) throw new NotFoundError('Save the main résumé first.')
  if (paper) await keepSizes(await chosenSizes(db))
}

/** Makes the approved reading the main résumé, in the chosen paper sizes. It can be repeated. */
export async function applyReading(db: Db, revision: number) {
  const row = await readingAt(db, revision)
  // Templates added by hand while this waited are never replaced.
  if (!row?.dataJson || hasOwnTemplates(jobApplierPaths())) return false
  if (row.approvedMs) return true
  const { resume } = SavedReading.parse(JSON.parse(row.dataJson))
  for (const region of await chosenSizes(db))
    await replaceMain(region, resumeBase(resume, region), jobApplierPaths().root)
  await keepSizes(await chosenSizes(db))
  await db
    .updateTable('jobApplierResumeReading')
    .set({ approvedMs: Date.now() })
    .where('revision', '=', revision)
    .execute()
  return true
}
