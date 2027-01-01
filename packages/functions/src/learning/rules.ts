import { randomUUID } from 'node:crypto'
import { load } from 'cheerio'
import type { z } from 'zod'
import { editorSnapshot, hasEditor, soleRegion } from '../job-applier/drafts.js'
import { jobApplierPaths } from '../job-applier/storage.js'
import { sentenceEffects } from '../job-applier/search-priorities.js'
import { trackedJobs } from '../job-applier/tracked-jobs.js'
import { countOutcomes } from './evaluate.js'
import { messagePeople, namesInMessages } from './approved-messages.js'
import { idsOf, lastDecisions, rulesFor, type Db, type RuleFor } from './learning-store.js'
import { cleanRule, namesIn, properNames, ruleProblem, type RuleProblem } from './rule-check.js'
import { Resume, Rule, type RulesView, type SaveRuleInput } from './learning.schemas.js'

type Paths = ReturnType<typeof jobApplierPaths>
type RuleRow = z.infer<typeof Rule>

/** Rules switched on at once for one résumé or one kind of person, or among the patterns. */
export const ruleLimit = 12
const day = 86_400_000

export const mainResumes = (paths: Paths) => {
  const sole = soleRegion(paths.root)
  return Resume.options.filter((resume) => (sole ? resume === sole : hasEditor(resume, paths.root)))
}

/** Everything a learned rule must not contain, from this computer's own records. */
export async function knownNames(
  db: Db,
  { resume, personGroup }: RuleFor,
  paths = jobApplierPaths(),
) {
  const [jobs, companies, messages] = await Promise.all([
    trackedJobs(db).execute(),
    db.selectFrom('jobApplierCompanies').select('name').execute(),
    personGroup ? namesInMessages(db) : { employers: [], titles: [], names: [] },
  ])
  const headings = mainResumes(paths).flatMap((id) => {
    const { template, fields } = editorSnapshot(id, paths.root)
    const $ = load(template)
    return $('article [data-field]')
      .toArray()
      .filter((node) => !$(node).closest('li').length)
      .flatMap((node) => namesIn(fields[$(node).attr('data-field')!] ?? ''))
  })
  return {
    employers: [
      ...headings,
      ...companies.map((c) => c.name).flatMap(namesIn),
      ...messages.employers.flatMap(namesIn),
    ],
    titles: [...jobs.map((job) => job.title), ...messages.titles],
    names: [
      ...mainResumes(paths).flatMap((id) =>
        properNames(Object.values(editorSnapshot(id, paths.root).fields)),
      ),
      ...messages.names,
    ],
    // A rule about messages quotes nothing.
    resumes: (personGroup ? [] : mainResumes(paths))
      .filter((id) => !resume || id === resume)
      .map((id) => Object.values(editorSnapshot(id, paths.root).fields).join('\n')),
  }
}

async function problemWith(db: Db, rule: Omit<RuleRow, 'ruleId'>, paths: Paths) {
  return ruleProblem(rule, await knownNames(db, rule, paths))
}

const parse = (row: { contested: number }) => Rule.parse({ ...row, contested: !!row.contested })
async function find(db: Db, ruleId: string) {
  const row = await db
    .selectFrom('jobApplierLearningRules')
    .selectAll()
    .where('ruleId', '=', ruleId)
    .executeTakeFirst()
  return row && parse(row)
}

/** Saves a typed rule, switched off, or new wording for any rule. */
export async function saveRule(
  db: Db,
  input: z.infer<typeof SaveRuleInput>,
  paths = jobApplierPaths(),
): Promise<RuleProblem | null> {
  const { ruleId, resume, ...change } = input
  const old = ruleId ? await find(db, ruleId) : undefined
  if (ruleId && !old) return 'missing'
  const text = cleanRule(change.text)
  // A rule never moves to another résumé, and a learned one keeps its stricter check.
  const next = {
    ...change,
    text,
    resume: old ? old.resume : resume,
    personGroup: old?.personGroup ?? null,
    factor: old?.factor ?? null,
    trackId: old?.trackId ?? null,
    status: old?.status ?? ('off' as const),
    origin: old?.origin ?? ('typed' as const),
    contested: old?.contested ?? false,
  }
  const problem = await problemWith(db, next, paths)
  if (problem) return problem
  if (old)
    await db
      .updateTable('jobApplierLearningRules')
      .set({ ...change, text })
      .where('ruleId', '=', old.ruleId)
      .execute()
  else
    await db
      .insertInto('jobApplierLearningRules')
      .values({
        ...next,
        contested: 0,
        pattern: resume ? 0 : 1,
        ruleId: randomUUID(),
        createdMs: Date.now(),
      })
      .execute()
  return null
}

/**
 * Only the person gets here: by their own click, or by asking the main chat for that exact rule.
 * Nothing else switches a rule on, except that a star, or a second job that is not a fit, is such a
 * click for the sentences about the scores that come from it (`saveReading` in
 * `scoring/readings.ts`).
 */
export async function switchRule(
  db: Db,
  { ruleId, on }: { ruleId: string; on: boolean },
  paths = jobApplierPaths(),
): Promise<RuleProblem | null> {
  const rule = await find(db, ruleId)
  if (!rule) return 'missing'
  const problem = on && (await problemWith(db, rule, paths))
  if (problem) return problem
  return db.transaction().execute(async (tx) => {
    const others = await rulesFor(tx, rule)
      .select('ruleId')
      .where('status', '=', 'on')
      .where('ruleId', '!=', ruleId)
      .execute()
    if (on && others.length >= ruleLimit) return 'full' as const
    const now = Date.now()
    await tx
      .updateTable('jobApplierLearningRules')
      .set({
        status: on ? 'on' : 'off',
        contested: 0,
        ...(on && rule.status !== 'on' ? { switchedOnMs: now, confirmedMs: now } : {}),
      })
      .where('ruleId', '=', ruleId)
      .execute()
    return null
  })
}

/** The person still wants a rule that has not been used for a while. */
export async function confirmRule(db: Db, ruleId: string): Promise<RuleProblem | null> {
  const done = await db
    .updateTable('jobApplierLearningRules')
    .set({ confirmedMs: Date.now() })
    .where('ruleId', '=', ruleId)
    .returning('ruleId')
    .executeTakeFirst()
  return done ? null : 'missing'
}

/** Deletes a rule and its link to the decisions behind it. The decisions stay. */
export async function forgetRule(db: Db, ruleId: string): Promise<RuleProblem | null> {
  await db.transaction().execute(async (tx) => {
    await tx.deleteFrom('jobApplierLearningSupport').where('ruleId', '=', ruleId).execute()
    await tx
      .deleteFrom('jobApplierLearningPatternRules')
      .where((e) => e.or([e('patternId', '=', ruleId), e('ruleId', '=', ruleId)]))
      .execute()
    await tx.deleteFrom('jobApplierLearningRules').where('ruleId', '=', ruleId).execute()
  })
  return null
}

/** What was learned and waits for a yes or no, the newest first. None while rules are off. */
export async function rulesForPerson(db: Db) {
  if (!(await learningEnabled(db))) return []
  const rows = await db
    .selectFrom('jobApplierLearningRules')
    .select('ruleId')
    .where('origin', '=', 'learned')
    .where('status', '=', 'suggested')
    .orderBy('createdMs', 'desc')
    .orderBy('ruleId')
    .execute()
  return rows.map(({ ruleId }) => ruleId)
}

export async function learningEnabled(db: Db) {
  const row = await db
    .selectFrom('jobApplierLearningSettings')
    .select('enabled')
    .executeTakeFirstOrThrow()
  return !!row.enabled
}
export const setLearning = (db: Db, enabled: boolean) =>
  db
    .updateTable('jobApplierLearningSettings')
    .set({ enabled: Number(enabled) })
    .execute()

export async function listRules(
  db: Db,
  paths = jobApplierPaths(),
  now = Date.now(),
): Promise<z.infer<typeof RulesView>> {
  const rows = await db
    .selectFrom('jobApplierLearningRules')
    .selectAll()
    .orderBy('createdMs', 'desc')
    .orderBy('ruleId')
    .execute()
  const decisions = await lastDecisions(db)
  const uses = await db
    .selectFrom('jobApplierLearningSuggestions as s')
    .innerJoin('jobApplierLearningRuns as r', 'r.runId', 's.runId')
    .select(['s.rulesJson', 'r.createdMs'])
    .where('s.rulesJson', '!=', '[]')
    .execute()
  const runs = await db
    .selectFrom('jobApplierLearningRuns')
    .select(['jobId', 'resume', 'createdMs'])
    .where('recovered', '=', 0)
    .execute()
  const support = await db
    .selectFrom('jobApplierLearningSupport as s')
    .innerJoin('jobApplierLearningEvents as e', 'e.eventId', 's.eventId')
    .select(['s.ruleId', 'e.jobId'])
    .execute()
  const notes = await db
    .selectFrom('jobApplierLearningSupport as s')
    .innerJoin('jobApplierApprovedMessages as m', 'm.lineId', 's.lineId')
    .innerJoin('jobApplierLineApprovals as a', 'a.lineId', 'm.lineId')
    .select(['s.ruleId', 'm.personName as name', (e) => e.fn.max('a.approvalId').as('approvalId')])
    .groupBy(['s.ruleId', 'm.lineId'])
    .orderBy('m.lineId')
    .execute()
  const starred = await db
    .selectFrom('jobApplierLearningSupport as s')
    .innerJoin('jobApplierJobChoices as c', 'c.choiceId', 's.choiceId')
    .select(['s.ruleId', 'c.jobId'])
    .execute()
  const effects = await sentenceEffects(db)
  const people = await messagePeople(db)
  const links = await db.selectFrom('jobApplierLearningPatternRules').selectAll().execute()
  return {
    counts: await countOutcomes(db),
    enabled: await learningEnabled(db),
    resumes: mainResumes(paths),
    people: [...new Set([...people, ...rows.flatMap((row) => row.personGroup ?? [])])],
    limit: ruleLimit,
    rules: rows.map((row) => {
      const { ruleId, resume } = row
      const used = uses.filter((u) => idsOf(u.rulesJson).includes(ruleId)).map((u) => u.createdMs)
      const lastUsedMs = used.length ? Math.max(...used) : null
      const since = Math.max(lastUsedMs ?? 0, row.confirmedMs ?? 0, row.switchedOnMs ?? 0)
      const jobsSince = new Set(
        runs
          .filter((run) => run.createdMs > since && (!resume || run.resume === resume))
          .map((run) => run.jobId),
      )
      const settled = decisions.filter(
        (d) => d.kind !== 'undo' && idsOf(d.rulesJson).includes(ruleId),
      )
      const jobs = new Map<string | null, number>()
      for (const s of [...support, ...starred])
        if (s.ruleId === ruleId) jobs.set(s.jobId, (jobs.get(s.jobId) ?? 0) + 1)
      return {
        ...parse(row),
        // The app does not keep which rules a draft of a message was written with, and one about the
        // scores counts in every one of them.
        stale:
          row.status === 'on' &&
          !row.personGroup &&
          !row.factor &&
          (now - since > 90 * day || jobsSince.size >= 20),
        effect: effects.get(ruleId) ?? null,
        lastUsedMs,
        accepted: settled.filter((d) => d.kind === 'accept').length,
        decided: settled.length,
        support: [...jobs].map(([jobId, count]) => ({ jobId, decisions: count })),
        messages: notes
          .filter((note) => note.ruleId === ruleId)
          .map(({ approvalId, name }) => ({ approvalId, name })),
        basedOn: links.filter((l) => l.patternId === ruleId).map((l) => l.ruleId),
      }
    }),
  }
}

/** The rules behind each suggestion of a run, and whether the run went without learned ones. */
export async function runRules(db: Db, runId: string) {
  const run = await db
    .selectFrom('jobApplierLearningRuns')
    .select('baseline')
    .where('runId', '=', runId)
    .executeTakeFirst()
  const suggestions = await db
    .selectFrom('jobApplierLearningSuggestions')
    .select(['field', 'rulesJson'])
    .where('runId', '=', runId)
    .where('rulesJson', '!=', '[]')
    .execute()
  const rules = await db.selectFrom('jobApplierLearningRules').select(['ruleId', 'text']).execute()
  const texts = new Map(rules.map((rule) => [rule.ruleId, rule.text]))
  return {
    baseline: !!run?.baseline,
    fields: Object.fromEntries(
      suggestions.map((s) => [s.field, idsOf(s.rulesJson).flatMap((id) => texts.get(id) ?? [])]),
    ),
  }
}
