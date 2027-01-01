import type { Insertable, Kysely } from 'kysely'
import type { DB } from '#job-db/schema.gen.js'
import { readStandings, updateTotals, type JobStanding } from '../job-applier/search-priorities.js'
import { ChoiceReading, type ChoiceView } from './choices.schemas.js'

type Db = Kysely<DB>
export type ChoiceKind = Insertable<DB['jobApplierJobChoices']>['kind']

/** A star or an application says yes to a job. */
const saysYes = (kind: ChoiceKind) => kind === 'star' || kind === 'apply'
const nothingToLearn: ChoiceReading = {
  ...{ state: 'skipped', despite: [], because: [], corrected: null },
}

/** Keeps what the person chose, with the scores and the place the job had when they did. */
export async function recordChoice(
  tx: Db,
  jobId: string,
  kind: ChoiceKind,
  { triage, standing }: JobStanding,
) {
  await tx
    .insertInto('jobApplierJobChoices')
    .values({
      ...{ jobId, kind },
      trackId: standing.track,
      place: standing.place,
      trackSize: standing.of,
      total: triage?.total ?? null,
      factorsJson: triage ? JSON.stringify(triage.factors) : null,
      // A sentence that lifted the job must not find support in its own work.
      readingJson: saysYes(kind) && triage?.learned.length ? JSON.stringify(nothingToLearn) : null,
      recovered: 0,
      atMs: Date.now(),
    })
    .execute()
  if (kind !== 'unstar') return
  const own = await tx
    .selectFrom('jobApplierJobChoices')
    .select('choiceId')
    .where('jobId', '=', jobId)
    .execute()
  await withdrawSentences(
    tx,
    own.map(({ choiceId }) => choiceId),
  )
}

/**
 * The choices that still stand, oldest first. An archived job that was restored was no choice, and
 * neither is a star that was taken off.
 */
export async function standingChoices(db: Db) {
  const rows = await db.selectFrom('jobApplierJobChoices').selectAll().orderBy('choiceId').execute()
  const lastOf = (back: ChoiceKind) =>
    new Map(rows.flatMap(({ kind, jobId, choiceId }) => (kind === back ? [[jobId, choiceId]] : [])))
  const [restored, unstarred] = [lastOf('restore'), lastOf('unstar')]
  // The reason for an archive can be changed afterwards. The newest one counts.
  const reasons = new Map(
    rows.flatMap(({ kind, jobId, choiceId }) =>
      kind === 'archive' || kind === 'not_a_fit' || kind === 'unavailable'
        ? [[jobId, choiceId]]
        : [],
    ),
  )
  return rows.filter(({ kind, jobId, choiceId }) => {
    if (kind === 'restore' || kind === 'unstar') return false
    if (kind === 'star') return choiceId > (unstarred.get(jobId) ?? 0)
    return (
      saysYes(kind) || (choiceId > (restored.get(jobId) ?? 0) && reasons.get(jobId) === choiceId)
    )
  })
}
export type Choice = Awaited<ReturnType<typeof standingChoices>>[number]

/** The rules that rest on a choice, each with all the choices it rests on. */
export async function restingOn(db: Db, choiceIds: number[]) {
  const rows = await db
    .selectFrom('jobApplierLearningSupport as s')
    .innerJoin('jobApplierLearningRules as r', 'r.ruleId', 's.ruleId')
    .select(['r.ruleId', 'r.text', 'r.status', 's.choiceId'])
    .where('r.origin', '=', 'choice')
    .where('s.choiceId', 'is not', null)
    .orderBy('r.createdMs')
    .orderBy('r.ruleId')
    .execute()
  const rules = new Map<string, { text: string; on: boolean; choices: number[] }>()
  for (const { ruleId, text, status, choiceId } of rows) {
    const rule = rules.get(ruleId) ?? { text, on: status === 'on', choices: [] }
    rules.set(ruleId, { ...rule, choices: [...rule.choices, choiceId!] })
  }
  return [...rules]
    .map(([ruleId, rule]) => ({ ruleId, ...rule }))
    .filter(({ choices }) => choices.some((id) => choiceIds.includes(id)))
}

const readingOf = ({ readingJson }: Pick<Choice, 'readingJson'>) =>
  readingJson ? ChoiceReading.parse(JSON.parse(readingJson)) : null

/** Not one that the person said was read wrong, until it is read again. */
export const teaches = (choice: Pick<Choice, 'readingJson'>) =>
  !['refused', 'waiting'].includes(readingOf(choice)?.state ?? '')

/**
 * Switches off the sentences behind these choices that no choice stands for any more, and puts the
 * scores back. A star that was taken off is none, and neither is one the person said was read wrong.
 */
export async function withdrawSentences(tx: Db, choiceIds: number[]) {
  const rules = (await restingOn(tx, choiceIds)).filter(({ on }) => on)
  if (!rules.length) return
  const counting = new Set(
    (await standingChoices(tx)).filter(teaches).map(({ choiceId }) => choiceId),
  )
  const off = rules.filter(({ choices }) => !choices.some((id) => counting.has(id)))
  if (!off.length) return
  await tx
    .updateTable('jobApplierLearningRules')
    .set({ status: 'off' })
    .where(
      'ruleId',
      'in',
      off.map(({ ruleId }) => ruleId),
    )
    .execute()
  await updateTotals(tx, 'choice')
}

/** The top fifth of a track, where the score said yes already. */
const atTheTop = ({ place, trackSize }: Choice) =>
  place !== null && place <= Math.ceil((trackSize ?? 0) / 5)

/**
 * The stars and applications that wait to be read. One of them is enough for a job. Those from
 * before choices were kept have no date, so they only serve as evidence.
 */
export async function pendingChoices(db: Db) {
  const yes = (await standingChoices(db)).filter(({ kind }) => saysYes(kind))
  const read = new Set(
    yes.flatMap((choice) =>
      ['read', 'refused'].includes(readingOf(choice)?.state ?? '') ? [choice.jobId] : [],
    ),
  )
  const newest = new Map(yes.map((choice) => [choice.jobId, choice.choiceId]))
  return yes
    .map((choice) => ({ ...choice, reading: readingOf(choice) }))
    .filter((choice) => {
      const { reading, jobId, choiceId } = choice
      if (!choice.factorsJson || choice.recovered) return false
      if (reading) return reading.state === 'waiting'
      return !read.has(jobId) && newest.get(jobId) === choiceId && !atTheTop(choice)
    })
}
export type PendingChoice = Awaited<ReturnType<typeof pendingChoices>>[number]

/** What the app took from each job the person said yes to, by job. */
export async function choiceViews(db: Db) {
  const choices = await standingChoices(db)
  const views = new Map<string, ChoiceView>()
  const shown = choices.flatMap((choice) => {
    const reading = saysYes(choice.kind) ? readingOf(choice) : null
    return reading && reading.state !== 'skipped'
      ? [{ choice, reading: { ...reading, state: reading.state } }]
      : []
  })
  if (!shown.length) return views
  const rules = await restingOn(
    db,
    shown.map(({ choice }) => choice.choiceId),
  )
  for (const { choice, reading } of shown) {
    const { choiceId, jobId, kind } = choice
    views.set(jobId, {
      ...reading,
      ...{ choiceId, applied: kind === 'apply' },
      sentences: rules
        .filter((rule) => rule.choices.includes(choiceId))
        .map(({ ruleId, text, on }) => ({ ruleId, text, on })),
    })
  }
  return views
}

/** Gives choices that were made before their job had scores the first ones it gets. */
export async function completeChoices(tx: Db, jobIds: string[]) {
  if (!jobIds.length) return
  const rows = await tx
    .selectFrom('jobApplierJobChoices')
    .select(['choiceId', 'jobId', 'recovered'])
    .where('jobId', 'in', jobIds)
    .where('factorsJson', 'is', null)
    .execute()
  if (!rows.length) return
  const standings = await readStandings(tx)
  for (const { choiceId, jobId, recovered } of rows) {
    const { triage, standing } = standings.get(jobId) ?? {}
    if (!triage) continue
    await tx
      .updateTable('jobApplierJobChoices')
      .set({
        trackId: standing?.track ?? null,
        ...(!recovered && { place: standing?.place ?? null, trackSize: standing?.of ?? null }),
        total: triage.total,
        factorsJson: JSON.stringify(triage.factors),
      })
      .where('choiceId', '=', choiceId)
      .execute()
  }
}
