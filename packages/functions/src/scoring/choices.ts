import type { Insertable, Kysely } from 'kysely'
import type { DB } from '#job-db/schema.gen.js'
import { readStandings, updateTotals, type JobStanding } from '../job-applier/search-priorities.js'
import { FactorScores, JudgedScores } from '../job-applier/search-priorities.schemas.js'
import { ChoiceReading, type ChoiceView } from './choices.schemas.js'
import { sentencesInPlay, withSentences } from './sentences.js'

type Db = Kysely<DB>
export type ChoiceKind = Insertable<DB['jobApplierJobChoices']>['kind']

/** A star or an application says yes to a job. */
export const saysYes = (kind: ChoiceKind) => kind === 'star' || kind === 'apply'
/** The only other choice that teaches. */
const saysNo = (kind: ChoiceKind) => kind === 'not_a_fit'
/** Jobs that have to agree before a sentence from “Not a fit” counts. */
export const agreeing = 2
/** Later choices that go against a sentence before it is switched off. */
const contesting = 2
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
  // A star taken off, an archive taken back, or one with another reason.
  const back = !saysYes(kind) && !saysNo(kind)
  if (back) {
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
  await settleContests(tx, back ? jobId : null)
}

/**
 * Switches off a sentence once two later choices went against what it did to those jobs, and the
 * person decides. Only when one of these choices is taken back does it count again by itself.
 */
async function settleContests(tx: Db, takenBack: string | null) {
  const sentences = await sentencesInPlay(tx)
  if (!sentences.length) return
  const choices = (await standingChoices(tx)).filter(({ kind }) => saysYes(kind) || saysNo(kind))
  const rows = await tx
    .selectFrom('jobApplierJobScores')
    .select(['jobId', 'factorsJson'])
    .where('factorsJson', 'is not', null)
    .execute()
  const scores = new Map(
    rows.map((row) => [row.jobId, JudgedScores.parse(JSON.parse(row.factorsJson!))]),
  )
  let changed = false
  for (const sentence of sentences) {
    const moved = (jobId: string, track: string | null) => {
      const judged = scores.get(jobId)
      if (!judged) return false
      const factors = FactorScores.parse(judged)
      return withSentences(factors, [sentence], judged.verdicts, track).learned.length > 0
    }
    // New wording or new scores are no reason to switch on what the person was asked about.
    if (!sentence.on && !(takenBack && moved(takenBack, sentence.trackId))) continue
    const against = new Set(
      choices
        .filter(
          ({ kind, atMs }) => saysNo(kind) === sentence.raises && atMs >= sentence.switchedOnMs,
        )
        .filter(({ jobId, trackId }) => moved(jobId, trackId))
        .map(({ jobId }) => jobId),
    )
    const contested = against.size >= contesting
    if (contested !== sentence.on) continue
    changed = true
    await tx
      .updateTable('jobApplierLearningRules')
      .set({ status: contested ? 'off' : 'on', contested: Number(contested) })
      .where('ruleId', '=', sentence.ruleId)
      .execute()
  }
  if (changed) await updateTotals(tx, 'choice')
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
    .innerJoin('jobApplierJobChoices as c', 'c.choiceId', 's.choiceId')
    .select(['r.ruleId', 'r.text', 'r.status', 's.choiceId', 'c.kind'])
    .where('r.origin', '=', 'choice')
    .where('s.choiceId', 'is not', null)
    .orderBy('r.createdMs')
    .orderBy('r.ruleId')
    .execute()
  const rules = new Map<
    string,
    { text: string; status: string; on: boolean; lowers: boolean; choices: number[] }
  >()
  for (const { ruleId, text, status, choiceId, kind } of rows) {
    const rule = rules.get(ruleId) ?? {
      ...{ text, status, on: status === 'on' },
      ...{ lowers: saysNo(kind), choices: [] },
    }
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

/** The jobs whose choices stand for a sentence. */
export const jobsBehind = (standing: Choice[], choiceIds: number[]) =>
  new Set(
    standing
      .filter((choice) => teaches(choice) && choiceIds.includes(choice.choiceId))
      .map(({ jobId }) => jobId),
  )

/**
 * Switches off the sentences behind these choices that no choice stands for any more, and puts the
 * scores back. A star that was taken off is none, and neither is one the person said was read wrong.
 * One from “Not a fit” waits again when a single job is left, and goes with its last one while it
 * was only suggested.
 */
export async function withdrawSentences(tx: Db, choiceIds: number[]) {
  const rules = (await restingOn(tx, choiceIds)).filter(({ status }) => status !== 'off')
  if (!rules.length) return
  const standing = await standingChoices(tx)
  let changed = false
  for (const { ruleId, on, lowers, choices } of rules) {
    const left = jobsBehind(standing, choices).size
    if (left >= (lowers ? agreeing : 1) || (left && !on)) continue
    if (on) {
      changed = true
      await tx
        .updateTable('jobApplierLearningRules')
        .set({ status: left ? 'suggested' : 'off' })
        .where('ruleId', '=', ruleId)
        .execute()
      continue
    }
    await tx.deleteFrom('jobApplierLearningSupport').where('ruleId', '=', ruleId).execute()
    await tx.deleteFrom('jobApplierLearningRules').where('ruleId', '=', ruleId).execute()
  }
  if (changed) await updateTotals(tx, 'choice')
}

/** The top fifth of a track, where the score said yes already. */
const atTheTop = ({ place, trackSize }: Choice) =>
  place !== null && place <= Math.ceil((trackSize ?? 0) / 5)

/** The last fifth, where it said no already. */
const atTheBottom = ({ place, trackSize }: Choice) =>
  place !== null && place > (trackSize ?? 0) - Math.ceil((trackSize ?? 0) / 5)

/**
 * The stars, applications and jobs that are not a fit that wait to be read. One yes and one no are
 * enough for a job. Those from before choices were kept have no date, so they only serve as
 * evidence.
 */
export async function pendingChoices(db: Db) {
  const teaching = (await standingChoices(db)).filter(({ kind }) => saysYes(kind) || saysNo(kind))
  const side = ({ jobId, kind }: Choice) => `${jobId} ${saysYes(kind)}`
  const read = new Set(
    teaching.flatMap((choice) =>
      ['read', 'refused'].includes(readingOf(choice)?.state ?? '') ? [side(choice)] : [],
    ),
  )
  const newest = new Map(teaching.map((choice) => [side(choice), choice.choiceId]))
  return teaching
    .map((choice) => ({ ...choice, reading: readingOf(choice) }))
    .filter((choice) => {
      const { reading, kind, choiceId } = choice
      if (!choice.factorsJson || choice.recovered) return false
      if (reading) return reading.state === 'waiting'
      const said = saysYes(kind) ? atTheTop(choice) : atTheBottom(choice)
      return !read.has(side(choice)) && newest.get(side(choice)) === choiceId && !said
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
