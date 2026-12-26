import { load } from 'cheerio'
import type { Kysely } from 'kysely'
import type { z } from 'zod'
import type { DB } from '#job-db/schema.gen.js'
import type { SingletonServices } from '../application-types.js'
import { editorSnapshot, parentRegion } from '../job-applier/drafts.js'
import type { DocumentContext, Proposal } from '../job-applier/outline.schemas.js'
import { digest, jobApplierPaths } from '../job-applier/storage.js'
import { roleOf } from '../job-applier/title-groups.js'
import type { LearningSection, Resume, SavedEdit } from './learning.schemas.js'

export type Db = Kysely<DB>
export type ResumeId = z.infer<typeof Resume>
export type Section = z.infer<typeof LearningSection>
export type Suggestion = Awaited<ReturnType<typeof suggestionsFor>>[number]
type Edit = z.infer<typeof SavedEdit>
type Paths = ReturnType<typeof jobApplierPaths>
type Written = Pick<z.infer<typeof DocumentContext>, 'id' | 'region' | 'title'>

export const idsOf = (json: string) => JSON.parse(json) as string[]

/** The text the editor saves when a suggestion is accepted, with its open prompt. */
export const acceptedText = (s: { proposedText: string; placeholder: string | null }) =>
  s.proposedText + (s.placeholder ? ' [[' + s.placeholder.replace(/[[\]]/g, '').trim() + ']]' : '')

/** Which part of the résumé a field is in. Contact details and dates are in none. */
export function sectionsOf(template: string) {
  const $ = load(template)
  const sections = new Map<string, Section>()
  const add = (selector: string, section: Section) => {
    for (const node of $(selector).toArray()) sections.set($(node).attr('data-field')!, section)
  }
  add('article li [data-field]', 'bullet')
  add('.page > p [data-field]', 'summary')
  add('.page .headline [data-field]', 'headline')
  // An inserted bullet carries its neighbour's field ID with a suffix.
  return (field: string) => sections.get(field.split('b')[0])
}

export const mainResume = (jobId: string, region: ResumeId, paths = jobApplierPaths()): ResumeId =>
  parentRegion(region, paths.root, jobId)

/**
 * The rules a run may use, strongest first: this résumé before patterns, typed before the rest,
 * then the newest. A baseline run leaves the learned ones out.
 */
async function rulesInForce(tx: Db, resume: ResumeId, titleGroup: string, baseline: number) {
  const rules = await tx
    .selectFrom('jobApplierLearningRules')
    .select(['ruleId', 'origin', 'pattern'])
    .where('status', '=', 'on')
    .where((e) =>
      e.exists(e.selectFrom('jobApplierLearningSettings').select('id').where('enabled', '=', 1)),
    )
    .where((e) => e.or([e('resume', '=', resume), e('pattern', '=', 1)]))
    .where((e) => e.or([e('titleGroup', 'is', null), e('titleGroup', '=', titleGroup)]))
    .orderBy('createdMs', 'desc')
    .orderBy('ruleId')
    .execute()
  const rank = (r: (typeof rules)[number]) => r.pattern * 2 + Number(r.origin !== 'typed')
  return rules
    .filter((rule) => !baseline || rule.origin !== 'learned')
    .sort((a, b) => rank(a) - rank(b))
}

/**
 * The run's row, written once. A step that runs again finds the first one. `writing` freezes the
 * rules the writer is about to be shown, so the reviewer sees the same ones.
 */
export async function ensureRun(
  db: Db,
  runId: string,
  data: Written,
  paths = jobApplierPaths(),
  writing = false,
) {
  const resume = mainResume(data.id, data.region === 'EU' ? 'eu' : 'us', paths)
  return db.transaction().execute(async (tx) => {
    const saved = await tx
      .selectFrom('jobApplierLearningRuns')
      .selectAll()
      .where('runId', '=', runId)
      .executeTakeFirst()
    if (saved) return saved
    const titleGroup = roleOf(data.title)
    const baseline = await isBaseline(tx, data.id)
    const rules = writing ? await rulesInForce(tx, resume, titleGroup, baseline) : []
    return tx
      .insertInto('jobApplierLearningRuns')
      .values({
        runId,
        jobId: data.id,
        resume,
        titleGroup,
        baseline,
        rulesJson: JSON.stringify(rules.map((rule) => rule.ruleId)),
        learnedRules: rules.filter((rule) => rule.origin === 'learned').length,
        provider: null,
        model: null,
        createdMs: Date.now(),
      })
      .returningAll()
      .executeTakeFirstOrThrow()
  })
}

/** Every fifth new job. A job keeps its place when its résumé is written again. */
async function isBaseline(db: Db, jobId: string) {
  const jobs = await db
    .selectFrom('jobApplierLearningRuns')
    .select(['jobId', (e) => e.fn.max('baseline').as('baseline')])
    .where('recovered', '=', 0)
    .groupBy('jobId')
    .execute()
  const known = jobs.find((job) => job.jobId === jobId)
  return known ? Number(known.baseline) : Number((jobs.length + 1) % 5 === 0)
}

export function suggestionRows(
  runId: string,
  changes: z.infer<typeof Proposal>['changes'],
  sectionOf: (field: string) => Section | undefined,
  rules: string[] = [],
) {
  return changes.flatMap((change) => {
    const section = sectionOf(change.field)
    if (!section) return []
    return {
      suggestionId: digest(JSON.stringify([runId, change.field])),
      runId,
      field: change.field,
      section,
      requirementIdsJson: JSON.stringify(change.requirementIds ?? []),
      originalText: change.original ?? null,
      proposedText: change.text,
      placeholder: change.placeholder ?? null,
      example: change.example ?? null,
      reason: change.reason ?? '',
      // The prompt labels the run's rules R1, R2 and so on. Any other label is ignored.
      rulesJson: JSON.stringify(rules.filter((_, i) => change.rules?.includes('R' + (i + 1)))),
    }
  })
}

/** Suggestions of every run but the newest are gone from the editor. */
export async function supersede(tx: Db, jobId: string, resume: ResumeId, atMs: number) {
  const runs = await tx
    .selectFrom('jobApplierLearningRuns')
    .select('runId')
    .where('jobId', '=', jobId)
    .where('resume', '=', resume)
    .orderBy('createdMs', 'desc')
    .orderBy('runId')
    .execute()
  const older = runs.slice(1).map((run) => run.runId)
  if (!older.length) return
  const gone = await tx
    .selectFrom('jobApplierLearningSuggestions as s')
    .select(['s.suggestionId', 's.runId', 's.field', 's.section'])
    .where('s.runId', 'in', older)
    .where((e) =>
      e.not(
        e.exists(
          e
            .selectFrom('jobApplierLearningEvents as v')
            .select('v.eventId')
            .whereRef('v.suggestionId', '=', 's.suggestionId')
            .where('v.kind', '=', 'superseded'),
        ),
      ),
    )
    .execute()
  if (gone.length)
    await tx
      .insertInto('jobApplierLearningEvents')
      .values(
        gone.map((s) => ({
          ...s,
          kind: 'superseded' as const,
          jobId,
          resume,
          reason: null,
          textBefore: null,
          textAfter: null,
          atMs,
        })),
      )
      .execute()
}

/**
 * Stores what the reviewer proposed, before the editor can show it. A failure is logged and the
 * suggestions still reach the person.
 */
export async function recordSuggestions(
  { kysely, logger }: Pick<SingletonServices, 'kysely' | 'logger'>,
  data: Written & Pick<z.infer<typeof DocumentContext>, 'document'>,
  result: Pick<z.infer<typeof Proposal>, 'changes' | 'eligible'>,
  runId: string | undefined,
  paths = jobApplierPaths(),
) {
  if (data.document !== 'resume' || !result.eligible || !runId) return
  try {
    const run = await ensureRun(kysely, runId, data, paths)
    const { template } = editorSnapshot(run.resume, paths.root)
    const rows = suggestionRows(runId, result.changes, sectionsOf(template), idsOf(run.rulesJson))
    await kysely.transaction().execute(async (tx) => {
      // A reviewer step that ran twice may have answered differently. The last answer is shown.
      await tx.deleteFrom('jobApplierLearningSuggestions').where('runId', '=', runId).execute()
      if (rows.length) await tx.insertInto('jobApplierLearningSuggestions').values(rows).execute()
      await supersede(tx, data.id, run.resume, Date.now())
    })
  } catch (error) {
    logger.warn('Résumé suggestions were not recorded: ' + (error as Error).name)
  }
}

/** The suggestions ever made for a job's copy, newest run first. */
export async function suggestionsFor(db: Db, jobId: string, resume: ResumeId) {
  return db
    .selectFrom('jobApplierLearningSuggestions as s')
    .innerJoin('jobApplierLearningRuns as r', 'r.runId', 's.runId')
    .selectAll('s')
    .where('r.jobId', '=', jobId)
    .where('r.resume', '=', resume)
    .orderBy('r.createdMs', 'desc')
    .orderBy('r.runId')
    .execute()
}

/** The saved text says what happened. The click settles only what the text leaves open. */
function decisionKind(
  action: 'accept' | 'reject' | undefined,
  suggestion: Suggestion | undefined,
  before: string,
  after: string,
): 'accept' | 'reject' | 'edit' {
  const took = !!suggestion && after === acceptedText(suggestion)
  const kept = after === before
  if (suggestion && took !== kept) return took ? 'accept' : 'reject'
  return action ?? (took ? 'accept' : kept ? 'reject' : 'edit')
}

/** Adds one row for each field a save decided or changed. It never edits an earlier row. */
export async function recordEdit(db: Db, edit: Edit, paths: Paths = jobApplierPaths()) {
  const { jobId, region, atMs, changes } = edit
  const resume = jobId ? mainResume(jobId, region, paths) : region
  const suggestions = jobId ? await suggestionsFor(db, jobId, resume) : []
  const sectionOf = sectionsOf(editorSnapshot(region, paths.root, jobId).template)
  const row = { jobId: jobId ?? null, resume, atMs, reason: null }
  const decided = edit.decisions.map((d) => {
    const suggestion = suggestions.find((s) => s.runId === d.run && s.field === d.field)
    const [textBefore, textAfter] = changes[d.field] ?? ['', '']
    const kind = d.reopen
      ? ('undo' as const)
      : decisionKind(d.action, suggestion, textBefore, textAfter)
    return {
      ...row,
      kind,
      suggestionId: suggestion?.suggestionId ?? null,
      runId: d.run,
      field: d.field,
      section: suggestion?.section ?? sectionOf(d.field) ?? null,
      batch: d.batch ?? 1,
      opened: Number(d.opened ?? false),
      reason: kind === 'reject' ? (d.reason ?? null) : null,
      textBefore,
      textAfter,
    }
  })
  const edited = Object.entries(changes).flatMap(([field, [textBefore, textAfter]]) => {
    const section = sectionOf(field)
    // Contact details, employers and dates are not wording, so they stay out of this record.
    if (!section || textBefore === textAfter || edit.decisions.some((d) => d.field === field))
      return []
    const suggestion = suggestions.find((s) => s.field === field)
    return {
      ...row,
      kind: 'edit' as const,
      suggestionId: suggestion?.suggestionId ?? null,
      runId: suggestion?.runId ?? null,
      field,
      section,
      batch: 1,
      opened: 0,
      textBefore,
      textAfter,
    }
  })
  const events = [...decided, ...edited]
  if (events.length) await db.insertInto('jobApplierLearningEvents').values(events).execute()
  if (events.some((event) => event.kind === 'reject')) await contestRules(db)
  return events
}

/** The last word on each suggestion: accepted, rejected, or open again after an undo. */
export const lastDecisions = (db: Db) =>
  db
    .selectFrom('jobApplierLearningEvents as e')
    .innerJoin('jobApplierLearningSuggestions as s', 's.suggestionId', 'e.suggestionId')
    .innerJoin('jobApplierLearningRuns as r', 'r.runId', 's.runId')
    .select(['e.eventId', 'e.kind', 'e.reason', 'e.batch', 'e.atMs', 'e.jobId', 's.rulesJson'])
    .where('e.kind', 'in', ['accept', 'reject', 'undo'])
    .where('r.recovered', '=', 0)
    .where((e) =>
      e.not(
        e.exists(
          e
            .selectFrom('jobApplierLearningEvents as later')
            .select('later.eventId')
            .whereRef('later.suggestionId', '=', 'e.suggestionId')
            .whereRef('later.eventId', '>', 'e.eventId')
            .where('later.kind', 'in', ['accept', 'reject', 'undo']),
        ),
      ),
    )
    .execute()

/** A bulk click may be unread, so it counts for half. */
export const weight = (batch: number) => (batch > 1 ? 0.5 : 1)

/** Two decisions against a rule since it was switched on turn it off and ask the person. */
async function contestRules(db: Db) {
  const rules = await db
    .selectFrom('jobApplierLearningRules')
    .select(['ruleId', 'switchedOnMs'])
    .where('status', '=', 'on')
    .execute()
  if (!rules.length) return
  const rejects = (await lastDecisions(db)).filter(
    // An untrue or irrelevant suggestion says nothing about the wording a rule asks for.
    (d) => d.kind === 'reject' && d.reason !== 'untrue' && d.reason !== 'irrelevant',
  )
  for (const { ruleId, switchedOnMs } of rules) {
    const against = rejects
      .filter((d) => d.atMs >= (switchedOnMs ?? 0) && idsOf(d.rulesJson).includes(ruleId))
      .reduce((sum, d) => sum + weight(d.batch), 0)
    if (against >= 2)
      await db
        .updateTable('jobApplierLearningRules')
        .set({ status: 'off', contested: 1 })
        .where('ruleId', '=', ruleId)
        .execute()
  }
}

/** The person's save is already on disk, so a problem with its record is logged and no more. */
export async function unlessItFails(
  logger: SingletonServices['logger'],
  record: () => Promise<unknown>,
) {
  try {
    await record()
  } catch (error) {
    logger.warn('A résumé edit was saved but not recorded: ' + (error as Error).name)
  }
}

/** Forgets everything recorded for a job, and the support it gave to rules. */
export async function removeJobLearning(db: Db, jobId: string) {
  await db.transaction().execute(async (tx) => {
    const runs = tx.selectFrom('jobApplierLearningRuns').select('runId').where('jobId', '=', jobId)
    const events = tx
      .selectFrom('jobApplierLearningEvents')
      .select('eventId')
      .where('jobId', '=', jobId)
    const suggestions = tx
      .selectFrom('jobApplierLearningSuggestions')
      .select('suggestionId')
      .where('runId', 'in', runs)
    await tx.deleteFrom('jobApplierLearningSupport').where('eventId', 'in', events).execute()
    await tx.deleteFrom('jobApplierLearningEvents').where('jobId', '=', jobId).execute()
    await tx
      .deleteFrom('jobApplierLearningOutcomes')
      .where('suggestionId', 'in', suggestions)
      .execute()
    await tx.deleteFrom('jobApplierLearningSuggestions').where('runId', 'in', runs).execute()
    await tx.deleteFrom('jobApplierLearningRuns').where('jobId', '=', jobId).execute()
  })
}
