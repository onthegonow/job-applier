import { randomUUID } from 'node:crypto'
import { sql, type Kysely, type Selectable } from 'kysely'
import type { z } from 'zod'
import type { DB } from '#job-db/schema.gen.js'
import { BadRequestError, NotFoundError } from '#pikku/error'
import type { SingletonServices } from '#pikku/function'
import type { Rule } from '../learning/learning.schemas.js'
import { suggestPeerRule } from '../learning/suggest-rules.js'
import { taskQueue } from '../providers/task-queue.js'
import { waitsForPerson } from '../services/background-browser.js'
import { readJobSearch } from './onboarding.js'
import { digest } from './storage.js'
import {
  maxPeers,
  PeerProfile,
  PeerRead,
  PeerStudy,
  PeerSuggestion,
  picksToLearn,
  type PeerFound,
  type PeerLearnState,
  type PeerRecommendation,
  type PeerStudyDetail,
  type PeerStudyState,
  type PeerSuggestionDecision,
  type PlacedPeerSuggestions,
  type StartPeerStudyInput,
  type VotePeerInput,
} from './peer-study.schemas.js'

type Db = Kysely<DB>
const studies = 'jobApplierPeerStudies'
const profiles = 'jobApplierPeerProfiles'
const suggestions = 'jobApplierPeerSuggestions'
const gone = () => new NotFoundError('This study was deleted.')

/** One reading run for each study. A study that is opened again gets a new one. */
export const studyWork = (studyId: string) =>
  ({ workflow: 'studyRolePeers', key: 'peers:' + studyId, again: 'when-finished' }) as const
export const commentWork = (studyId: string) =>
  ({ workflow: 'commentOnPeers', key: 'peers:' + studyId, again: 'when-finished' }) as const
export const learnWork = (studyId: string) =>
  ({ workflow: 'learnFromPeers', key: 'peers:' + studyId, again: 'when-finished' }) as const

/** `https://www.linkedin.com/in/<slug>/` for any link to a profile, or null for another link. */
export function profileUrl(link: string): string | null {
  const text = link.trim()
  if (!URL.canParse(text)) return null
  const { protocol, hostname, pathname } = new URL(text)
  const slug = /^\/in\/([^/]+)/.exec(pathname)?.[1]
  if (!/^https?:$/.test(protocol) || !/^(?:[\w-]+\.)?linkedin\.com$/.test(hostname) || !slug)
    return null
  return `https://www.linkedin.com/in/${slug.toLowerCase()}/`
}

/** The same as `pickOf`. */
const pick = sql<number>`case when vote <> 0 then vote else coalesce(agent_pick, 0) end`

const studyRows = (db: Db) =>
  db
    .selectFrom('jobApplierPeerStudies as s')
    .selectAll('s')
    .select((eb) => {
      const count = (where: ReturnType<typeof sql<boolean>>) =>
        eb
          .selectFrom('jobApplierPeerProfiles as p')
          .select(eb.fn.countAll<number>().as('n'))
          .whereRef('p.studyId', '=', 's.id')
          .where(where)
      return [
        count(sql<boolean>`true`).as('found'),
        count(sql<boolean>`p.read_state = 'read'`).as('read'),
        count(sql<boolean>`p.vote = 1`).as('up'),
        count(sql<boolean>`p.vote = -1`).as('down'),
        count(sql<boolean>`${pick} = 1 and p.read_state = 'read'`).as('picked'),
      ]
    })
type StudyRow = Awaited<ReturnType<ReturnType<typeof studyRows>['executeTakeFirstOrThrow']>>

const toStudy = (row: StudyRow): PeerStudy =>
  PeerStudy.parse({
    ...row,
    industries: JSON.parse(row.industriesJson),
    counts: {
      found: Number(row.found),
      read: Number(row.read),
      up: Number(row.up),
      down: Number(row.down),
      picked: Number(row.picked),
    },
    canLearn: Number(row.picked) >= picksToLearn,
    createdAt: row.createdMs,
    updatedAt: row.updatedMs,
  })
const toProfile = (row: Selectable<DB['jobApplierPeerProfiles']>): PeerProfile =>
  PeerProfile.parse({
    ...row,
    experience: JSON.parse(row.experienceJson),
    skills: JSON.parse(row.skillsJson),
    education: JSON.parse(row.educationJson),
    unreadable: JSON.parse(row.unreadableJson),
    extras: JSON.parse(row.extrasJson),
  })

/** Every study, newest first. */
export const listStudies = async (db: Db) =>
  (await studyRows(db).orderBy('s.createdMs', 'desc').orderBy('s.id').execute()).map(toStudy)

/** One study, or null when it was deleted. */
export async function findStudy(db: Db, studyId: string): Promise<PeerStudy | null> {
  const row = await studyRows(db).where('s.id', '=', studyId).executeTakeFirst()
  return row ? toStudy(row) : null
}

/** Votes have settled once none has changed for this long. */
const settlingMs = 30_000
export const votesSettled = (votedMs: number | null, now = Date.now()) =>
  now - (votedMs ?? 0) >= settlingMs

type Runs = Pick<NonNullable<SingletonServices['workflowRunService']>, 'getRunSteps'>
/** What the work on a study waits for. Its run knows of a usage limit, and the rows know the rest. */
async function waitingFor(db: Db, row: StudyRow, runs?: Runs) {
  const reads = row.state === 'finding' || row.state === 'reading'
  const runId = reads
    ? row.runId
    : row.commentState === 'running'
      ? row.commentRunId
      : row.learnState === 'running'
        ? row.learnRunId
        : null
  if (!runId) return null
  const steps = (await runs?.getRunSteps(runId)) ?? []
  if (
    steps.some((s) => s.stepName.startsWith('Wait out the usage limit') && s.status !== 'succeeded')
  )
    return 'limit'
  if (reads) {
    // It keeps its turn while neither browser can go on, until the person signs in to one.
    if (await waitsForPerson(db, runId)) return 'signIn'
    const seat = db.selectFrom('jobApplierOutreachState').select('browserRun')
    return (await seat.executeTakeFirst())?.browserRun === runId ? null : 'browser'
  }
  return runId === row.learnRunId && !votesSettled(row.votedMs) ? 'votes' : null
}

/** One study with its people and suggestions, as the page shows it. */
export async function readStudy(
  db: Db,
  studyId: string,
  runs?: Runs,
): Promise<z.infer<typeof PeerStudyDetail>> {
  const [row, people, ideas] = await Promise.all([
    studyRows(db).where('s.id', '=', studyId).executeTakeFirst(),
    db
      .selectFrom(profiles)
      .selectAll()
      .where('studyId', '=', studyId)
      .orderBy(pick, 'desc')
      .orderBy('position')
      .execute(),
    db
      .selectFrom(suggestions)
      .selectAll()
      .where('studyId', '=', studyId)
      // Where the person's own two documents disagree comes first.
      .orderBy(sql`support > 0`)
      .orderBy('support', 'desc')
      .orderBy('createdMs')
      .orderBy('id')
      .execute(),
  ])
  if (!row) throw gone()
  return {
    study: toStudy(row),
    profiles: people.map(toProfile),
    suggestions: ideas.map(toSuggestion),
    ownProfile: row.ownProfileJson !== null,
    waitsFor: await waitingFor(db, row, runs),
  }
}

/** The person's own profile as this study read it, or null. */
export async function readOwnProfile(db: Db, studyId: string): Promise<PeerRead | null> {
  const row = await db
    .selectFrom(studies)
    .select('ownProfileJson')
    .where('id', '=', studyId)
    .executeTakeFirst()
  return row?.ownProfileJson ? PeerRead.parse(JSON.parse(row.ownProfileJson)) : null
}

/**
 * Up to six industries to spread the people over: the most frequent ones of the tracked jobs'
 * employers or, when none is known, the keywords of the saved search.
 */
export async function defaultIndustries(db: Db): Promise<string[]> {
  const [known, search] = await Promise.all([
    db
      .selectFrom('jobApplierJobs as j')
      .innerJoin('jobApplierCompanies as c', 'c.companyId', 'j.companyId')
      .select('c.industry')
      .where(sql<boolean>`trim(coalesce(c.industry, '')) <> ''`)
      .groupBy(sql`lower(trim(c.industry))`)
      .orderBy((eb) => eb.fn.countAll(), 'desc')
      .orderBy('c.industry')
      .limit(6)
      .execute(),
    readJobSearch(db),
  ])
  const industries = known.map(({ industry }) => industry!.trim().slice(0, 100))
  return industries.length ? industries : (search?.keywords.slice(0, 6) ?? [])
}

/**
 * The study to run for a role. An unfinished one is returned as it is, and one that waited for the
 * person goes on with what it has read. Otherwise it is new, and older ones stay.
 */
export async function openStudy(
  db: Db,
  input: z.infer<typeof StartPeerStudyInput>,
  now = Date.now(),
): Promise<string> {
  const role = input.role.trim()
  const industries = input.industries ?? (await defaultIndustries(db))
  return db.transaction().execute(async (tx) => {
    const open = await tx
      .selectFrom(studies)
      .select(['id', 'state'])
      .where(sql<boolean>`lower(trim(role)) = lower(${role})`)
      .where('state', 'in', ['finding', 'reading', 'needs_person'])
      .orderBy(sql`state = 'needs_person'`)
      .orderBy('createdMs', 'desc')
      .executeTakeFirst()
    if (open) {
      if (open.state === 'needs_person')
        await tx
          .updateTable(studies)
          .set({ state: 'finding', problem: null, updatedMs: now })
          .where('id', '=', open.id)
          .execute()
      return open.id
    }
    const id = randomUUID()
    await tx
      .insertInto(studies)
      .values({
        id,
        role,
        industriesJson: JSON.stringify(industries),
        size: 'largest',
        origin: input.origin,
        state: 'finding',
        createdMs: now,
        updatedMs: now,
      })
      .execute()
    return id
  })
}

/** Changes a study that is still there. False when it was deleted. */
async function change(
  db: Db,
  studyId: string,
  set: Partial<{
    state: PeerStudyState
    problem: string | null
    runId: string
    ownProfileJson: string
    learnState: PeerLearnState
    learnRunId: string
    refusedRules: number
    learnedMark: string | null
    commentState: PeerLearnState
    commentProblem: string | null
    commentRunId: string
    votedMs: number
  }>,
) {
  const { numUpdatedRows } = await db
    .updateTable(studies)
    .set({ ...set, updatedMs: Date.now() })
    .where('id', '=', studyId)
    .executeTakeFirst()
  return numUpdatedRows > 0n
}

/** Records how far a study is, and why it stopped. */
export const setStudyState = (
  db: Db,
  studyId: string,
  state: PeerStudyState,
  problem: string | null = null,
) => change(db, studyId, { state, problem })

/** Records which run reads the study. */
export const setStudyRun = (db: Db, studyId: string, runId: string) =>
  change(db, studyId, { runId })

/** Records how learning from the picks went. The study's own state stays. */
export const setLearnState = (
  db: Db,
  studyId: string,
  learnState: PeerLearnState,
  rest: {
    learnRunId?: string
    refusedRules?: number
    problem?: string | null
    /** Null makes the next comparison run although the picks are the same. */
    learnedMark?: string | null
  } = {},
) => change(db, studyId, { learnState, ...rest })

/** Records where the comments on the examples are. */
export const setCommentState = (
  db: Db,
  studyId: string,
  commentState: PeerLearnState,
  rest: { commentRunId?: string; commentProblem?: string | null } = {},
) => change(db, studyId, { commentState, ...rest })

/** A mark of what a comparison learns from. It is another one after each change of a pick or note. */
export async function picksMark(db: Db, studyId: string): Promise<string> {
  const rows = await db
    .selectFrom(profiles)
    .select(['url', 'note', 'readState', pick.as('pick')])
    .where('studyId', '=', studyId)
    .where(pick, '<>', 0)
    .orderBy('position')
    .execute()
  return digest(JSON.stringify(rows.map((row) => [row.url, row.pick, row.readState, row.note])))
}

/** The picks as they are now: their mark, the one last learned from, and whether they settled. */
export async function readPicks(db: Db, studyId: string) {
  const row = await db
    .selectFrom(studies)
    .select(['votedMs', 'learnedMark'])
    .where('id', '=', studyId)
    .executeTakeFirst()
  if (!row) return null
  const mark = await picksMark(db, studyId)
  return { mark, learned: row.learnedMark === mark, settled: votesSettled(row.votedMs) }
}

/**
 * Ends a comparison. Picks that changed while it ran leave it `running`: the check for
 * unfinished studies then starts the next one. Read and written together, so no vote falls between.
 */
export const settleLearning = (db: Db, studyId: string, problem: string | null) =>
  db.transaction().execute(async (tx) => {
    const failed = problem !== null
    const picks = failed ? null : await readPicks(tx, studyId)
    const state = failed ? 'failed' : picks?.learned ? 'done' : 'running'
    return setLearnState(tx, studyId, state, { problem })
  })

/** Whether the picks can be learned from and are others than those last learned from. */
async function wantsComparison(db: Db, studyId: string) {
  const study = await findStudy(db, studyId)
  if (study?.state !== 'ready' || !study.canLearn || study.commentState === 'running') return false
  return !(await readPicks(db, studyId))?.learned
}

// The saved states say which work is due. `continuePeerStudy` starts it, so what a crash cut off
// between a save and the start of its run is found again.

/** Records how the reading ended. With enough people, the assistant's comments are due next. */
export const settleReading = (
  db: Db,
  studyId: string,
  state: PeerStudyState,
  problem: string | null,
) =>
  db.transaction().execute(async (tx) => {
    if (!(await setStudyState(tx, studyId, state, problem))) return false
    if (state !== 'ready') return true
    if ((await uncommented(tx, studyId)).length)
      return setCommentState(tx, studyId, 'running', { commentProblem: null })
    return !(await wantsComparison(tx, studyId)) || setLearnState(tx, studyId, 'running')
  })

/** Ends the comments. With enough picks, the comparison is due next. */
export const settleComments = (db: Db, studyId: string, problem: string | null) =>
  db.transaction().execute(async (tx) => {
    const state = problem === null ? 'done' : 'failed'
    if (!(await setCommentState(tx, studyId, state, { commentProblem: problem }))) return false
    if (problem !== null || !(await wantsComparison(tx, studyId))) return true
    return setLearnState(tx, studyId, 'running', { problem: null })
  })

/** The workflow each unfinished study needs now, for all studies or for one. */
export async function dueWork(db: Db, studyId?: string) {
  const rows = await db
    .selectFrom(studies)
    .select(['id', 'state', 'commentState'])
    .where((e) =>
      e.or([
        e('state', 'in', ['finding', 'reading']),
        e('commentState', '=', 'running'),
        e('learnState', '=', 'running'),
      ]),
    )
    .$if(studyId !== undefined, (all) => all.where('id', '=', studyId!))
    .execute()
  return rows.map(({ id, state, commentState }) => ({
    studyId: id,
    work:
      state === 'finding' || state === 'reading'
        ? ('reading' as const)
        : commentState === 'running'
          ? ('comments' as const)
          : ('comparison' as const),
  }))
}

/** The read examples that the assistant has not commented on. `number` never changes. */
export async function uncommented(db: Db, studyId: string) {
  const rows = await db
    .selectFrom(profiles)
    .selectAll()
    .where('studyId', '=', studyId)
    .where('readState', '=', 'read')
    .where('agentPick', 'is', null)
    .orderBy('position')
    .execute()
  return rows.map((row) => ({ number: row.position + 1, profile: toProfile(row) }))
}

/**
 * Keeps the assistant's pick and comment on each example, once. They have columns of their own, so
 * the person's vote and note stay as they are. False when the study was deleted.
 */
export async function saveComments(
  db: Db,
  studyId: string,
  comments: { number: number; pick: -1 | 1; comment: string }[],
): Promise<boolean> {
  return db.transaction().execute(async (tx) => {
    if (!(await studyExists(tx, studyId))) return false
    for (const { number, pick: agentPick, comment: agentComment } of comments)
      await tx
        .updateTable(profiles)
        .set({ agentPick, agentComment })
        .where('studyId', '=', studyId)
        .where('position', '=', number - 1)
        .where('readState', '=', 'read')
        .where('agentPick', 'is', null)
        .execute()
    return true
  })
}

/** Keeps the person's own profile, to compare with. */
export const saveOwnProfile = (db: Db, studyId: string, own: PeerRead) =>
  change(db, studyId, { ownProfileJson: JSON.stringify(PeerRead.parse(own)) })

const studyExists = async (db: Db, studyId: string) =>
  !!(await db.selectFrom(studies).select('id').where('id', '=', studyId).executeTakeFirst())

/**
 * Keeps the people a search found, up to 15 for a study. Someone who is there already stays as
 * they are, so a step that runs twice changes nothing. False when the study was deleted.
 */
export async function saveFound(db: Db, studyId: string, found: PeerFound[]): Promise<boolean> {
  return db.transaction().execute(async (tx) => {
    if (!(await studyExists(tx, studyId))) return false
    const rows = await tx
      .selectFrom(profiles)
      .select(['url', 'position'])
      .where('studyId', '=', studyId)
      .execute()
    const known = new Set(rows.map(({ url }) => url))
    let position = Math.max(-1, ...rows.map((row) => row.position))
    for (const { url: link, name, headline, location, company, companySize, industry } of found) {
      const url = profileUrl(link)
      if (!url || known.has(url) || known.size >= maxPeers) continue
      known.add(url)
      await tx
        .insertInto(profiles)
        .values({
          studyId,
          url,
          name,
          headline,
          location,
          company,
          companySize,
          industry,
          position: ++position,
        })
        .execute()
    }
    return true
  })
}

/** The people of a study who were found and not read yet, in the order they were found. */
export const unreadProfiles = async (db: Db, studyId: string): Promise<string[]> =>
  (
    await db
      .selectFrom(profiles)
      .select('url')
      .where('studyId', '=', studyId)
      .where('readState', '=', 'found')
      .orderBy('position')
      .execute()
  ).map(({ url }) => url)

/**
 * Keeps what was read of people the study found. Votes and notes stay, and what the search showed
 * stays where the profile gave nothing. A link the study does not have is left out. False when the
 * study was deleted.
 */
export async function saveRead(db: Db, studyId: string, read: PeerRead[]): Promise<boolean> {
  return db.transaction().execute(async (tx) => {
    if (!(await studyExists(tx, studyId))) return false
    for (const each of read) {
      const url = profileUrl(each.url)
      if (!url) continue
      const { name, headline, location, company, companySize, industry } = each
      const shown = Object.fromEntries(
        Object.entries({
          name,
          headline,
          location,
          company,
          companySize,
          industry,
        }).filter(([, text]) => text.trim()),
      )
      await tx
        .updateTable(profiles)
        .set({
          ...shown,
          about: each.about,
          experienceJson: JSON.stringify(each.experience),
          skillsJson: JSON.stringify(each.skills),
          educationJson: JSON.stringify(each.education),
          unreadableJson: JSON.stringify(each.unreadable),
          extrasJson: JSON.stringify(each.extras),
          readState: 'read',
          readMs: Date.now(),
        })
        .where('studyId', '=', studyId)
        .where('url', '=', url)
        .execute()
    }
    return true
  })
}

/** Keeps that these profiles could not be read. One that was read before stays read. */
export async function markUnreadable(db: Db, studyId: string, links: string[]): Promise<boolean> {
  const urls = links.map(profileUrl).filter((url) => url !== null)
  if (urls.length)
    await db
      .updateTable(profiles)
      .set({ readState: 'unreadable', readMs: Date.now() })
      .where('studyId', '=', studyId)
      .where('url', 'in', urls)
      .where('readState', '=', 'found')
      .execute()
  return studyExists(db, studyId)
}

/** Records the person's vote, and their note when they gave one. */
export async function voteProfile(
  db: Db,
  { studyId, url: link, vote, note }: z.infer<typeof VotePeerInput>,
  /** Whether other picks make another comparison due. */
  compare = false,
): Promise<PeerStudy> {
  const url = profileUrl(link)
  if (!url) throw new BadRequestError('Give the profile link as the study has it.')
  const study = await db.transaction().execute(async (tx) => {
    const before = await picksMark(tx, studyId)
    const { numUpdatedRows } = await tx
      .updateTable(profiles)
      .set({ vote, ...(note !== undefined && { note }) })
      .where('studyId', '=', studyId)
      .where('url', '=', url)
      .executeTakeFirst()
    if (!(await studyExists(tx, studyId))) throw gone()
    if (!numUpdatedRows) throw new NotFoundError('This profile is not in the study.')
    // To agree with the assistant changes nothing for a comparison.
    if ((await picksMark(tx, studyId)) !== before) {
      await change(tx, studyId, { votedMs: Date.now() })
      if (compare && (await wantsComparison(tx, studyId)))
        await setLearnState(tx, studyId, 'running', { problem: null })
    }
    return findStudy(tx, studyId)
  })
  if (!study) throw gone()
  return study
}

/** How the person's own words are kept in the column that holds the place of an option. */
const ownWords = -1
const toSuggestion = (row: Selectable<DB['jobApplierPeerSuggestions']>): PeerSuggestion =>
  PeerSuggestion.parse({
    ...row,
    current: row.currentText,
    options: JSON.parse(row.optionsJson),
    choice: row.choice === ownWords ? 'own' : row.choice,
  })

/**
 * Records the person's answer to a suggestion. What is left out stays, except that another answer
 * opens one again that was done.
 */
export async function decideSuggestion(
  db: Db,
  { id, choice, ownText, done }: z.infer<typeof PeerSuggestionDecision>,
): Promise<PeerSuggestion> {
  return db.transaction().execute(async (tx) => {
    const now = toSuggestion(
      await tx
        .selectFrom(suggestions)
        .selectAll()
        .where('id', '=', id)
        .executeTakeFirstOrThrow(() => new NotFoundError('This suggestion is no longer there.')),
    )
    if (now.target === 'resume')
      throw new BadRequestError('The person switches this one on with their résumé rules.')
    if (typeof choice === 'number' && !now.options[choice])
      throw new BadRequestError('This suggestion has no such option.')
    const other =
      (choice !== undefined && choice !== now.choice) ||
      (ownText !== undefined && ownText !== now.ownText)
    const isDone = done ?? (other ? false : undefined)
    const set = {
      ...(choice !== undefined && {
        choice: choice === 'own' ? ownWords : choice,
      }),
      ...(ownText !== undefined && { ownText }),
      ...(isDone !== undefined && {
        state: isDone ? ('done' as const) : ('suggested' as const),
      }),
    }
    if (!Object.keys(set).length) return now
    return toSuggestion(
      await tx
        .updateTable(suggestions)
        .set(set)
        .where('id', '=', id)
        .returningAll()
        .executeTakeFirstOrThrow(),
    )
  })
}

/**
 * Deletes a study with everything it read. A learned rule stays, because it holds no one's data.
 *
 * A run that is still going is not cancelled: Pikku would skip its last steps, which give the
 * browser back. Its open tasks are withdrawn with their text, and every save it still makes finds
 * no study and keeps nothing.
 */
export async function deleteStudy(db: Db, studyId: string): Promise<boolean> {
  const study = await db
    .selectFrom(studies)
    .select(['runId', 'commentRunId', 'learnRunId'])
    .where('id', '=', studyId)
    .executeTakeFirst()
  if (!study) return false
  await db.transaction().execute(async (tx) => {
    await tx.deleteFrom(suggestions).where('studyId', '=', studyId).execute()
    await tx.deleteFrom(profiles).where('studyId', '=', studyId).execute()
    await tx.deleteFrom(studies).where('id', '=', studyId).execute()
  })
  const runs = [study.runId, study.commentRunId, study.learnRunId].filter((id) => id !== null)
  if (runs.length) {
    const queue = taskQueue(db)
    const tasks = await db
      .selectFrom('jobApplierAssistantTasks')
      .select('taskId')
      .where('runId', 'in', runs)
      .execute()
    for (const { taskId } of tasks) await queue.clear(taskId)
  }
  return true
}

/**
 * Studies that wait for the person: a run that had to stop, or examples and recommendations that
 * they have neither voted on nor answered. One the assistant still works on waits for nobody.
 */
export async function studiesForPerson(db: Db) {
  const rows = await studyRows(db)
    .select((e) =>
      e
        .exists(
          e
            .selectFrom('jobApplierPeerSuggestions as g')
            .select('g.id')
            .whereRef('g.studyId', '=', 's.id')
            .where((g) => g.or([g('g.choice', 'is not', null), g('g.state', '<>', 'suggested')])),
        )
        .as('answered'),
    )
    .where('s.state', 'in', ['ready', 'needs_person'])
    .execute()
  return rows.flatMap((row) => {
    const { id, state, runId } = row
    const works = row.commentState === 'running' || row.learnState === 'running'
    const looked = Number(row.up) + Number(row.down) > 0 || !!row.answered
    return state === 'needs_person' || (Number(row.found) && !works && !looked)
      ? [{ id, state: state as 'ready' | 'needs_person', runId }]
      : []
  })
}

type Recommended = Omit<PeerRecommendation, 'text'>
type NewSuggestion = { id: string; text: string; support: number } & (
  | ({ target: 'linkedin' } & Recommended)
  | {
      target: 'resume'
      section: z.infer<typeof Rule>['section']
      kind: z.infer<typeof Rule>['kind']
    }
)

const recommendedColumns = ({ source, current, options, recommended }: Recommended) => ({
  source,
  currentText: current,
  optionsJson: JSON.stringify(options),
  recommended,
})
/** Whether the person has left a suggestion alone. Words they began are theirs, too. */
const isOpen = (row: { state: string; choice: number | null; ownText: string }) =>
  row.state === 'suggested' && row.choice === null && !row.ownText.trim()

/** What a comparison leaves as it is, and so must not suggest again in other words. */
export async function settledSuggestions(db: Db, studyId: string) {
  const rows = await db
    .selectFrom(suggestions)
    .select(['section', 'text', 'state', 'choice', 'ownText', 'placed'])
    .where('studyId', '=', studyId)
    .where('target', '=', 'linkedin')
    .orderBy('id')
    .execute()
  return rows
    .filter((row) => row.placed || !isOpen(row))
    .map(({ section, text }) => ({ section, text }))
}

type Placed = z.infer<typeof PlacedPeerSuggestions>['items'][number]
const refusedFor = (reason: string): Placed => ({
  outcome: 'refused',
  id: null,
  reason,
})

/**
 * Puts recommendations of the main chat on a study. One that is there already, with the same words
 * in the same place, is brought up to date, so a second call adds nothing. What the person has
 * answered stays as it is. A text in place of an item is why that item was refused before.
 */
export const placeSuggestions = (
  db: Db,
  studyId: string,
  items: (string | (PeerRecommendation & { support: number; replaces?: string }))[],
): Promise<Placed[]> =>
  db.transaction().execute(async (tx) => {
    if (!(await studyExists(tx, studyId))) throw gone()
    const outcomes: Placed[] = []
    for (const item of items) {
      if (typeof item === 'string') {
        outcomes.push(refusedFor(item))
        continue
      }
      const { section, text, support, replaces } = item
      const rows = await tx
        .selectFrom(suggestions)
        .selectAll()
        .where('studyId', '=', studyId)
        .where('target', '=', 'linkedin')
        .execute()
      const same = rows.find(
        (row) => row.section === section && row.text.toLowerCase() === text.toLowerCase(),
      )
      const old = rows.find((row) => row.id === replaces)
      const set = { text, support, placed: 1, ...recommendedColumns(item) }
      const alike =
        same && Object.entries(set).every(([key, value]) => same[key as keyof typeof set] === value)
      if ((same && !alike && !isOpen(same)) || (old && old !== same && !isOpen(old))) {
        outcomes.push(refusedFor('The person has answered that one, so it stays as it is.'))
        continue
      }
      // Once it was replaced, the old one is gone and the new one is there.
      if (replaces && !old && !same) {
        outcomes.push(refusedFor('This study has no suggestion with the ID in `replaces`.'))
        continue
      }
      const id = same?.id ?? old?.id ?? randomUUID()
      if (same) {
        if (!alike) await tx.updateTable(suggestions).set(set).where('id', '=', id).execute()
        if (old && old !== same) await tx.deleteFrom(suggestions).where('id', '=', old.id).execute()
      } else if (old)
        await tx
          .updateTable(suggestions)
          .set({ section, ...set })
          .where('id', '=', id)
          .execute()
      else
        await tx
          .insertInto(suggestions)
          .values({
            id,
            studyId,
            target: 'linkedin',
            section,
            ...set,
            createdMs: Date.now(),
          })
          .execute()
      const replaced = (old && old !== same) || (same && !alike)
      outcomes.push({
        outcome: replaced ? 'replaced' : same ? 'unchanged' : 'added',
        id,
        reason: null,
      })
    }
    return outcomes
  })

/**
 * Keeps what a learning run found, in place of what earlier runs suggested and the person has not
 * answered. What the main chat put there stays. Nothing is kept when the picks changed since `mark`
 * was taken: the next comparison is due then. A résumé preference also becomes a rule, switched off, and is decided once that rule was
 * switched on or off. Every ID comes from the run, so saving again changes nothing. False when the
 * study was deleted.
 */
export async function saveSuggestions(
  db: Db,
  studyId: string,
  ideas: NewSuggestion[],
  { refusedRules, mark }: { refusedRules: number; mark: string },
): Promise<boolean> {
  const mine = new Set(ideas.map(({ id }) => id))
  return db.transaction().execute(async (tx) => {
    if (!(await studyExists(tx, studyId))) return false
    if ((await picksMark(tx, studyId)) !== mark) return true
    await setLearnState(tx, studyId, 'running', { refusedRules, learnedMark: mark })
    const rows = await tx
      .selectFrom('jobApplierPeerSuggestions as s')
      .leftJoin('jobApplierLearningRules as r', 'r.ruleId', 's.ruleId')
      .select(['s.id', 's.target', 's.section', 's.text', 's.state', 's.ruleId', 'r.status'])
      .select(['s.choice', 's.ownText', 's.placed'])
      .where('s.studyId', '=', studyId)
      .execute()
    const old = rows.filter(
      (row) =>
        !mine.has(row.id) &&
        !row.placed &&
        isOpen(row) &&
        (row.status ?? 'suggested') === 'suggested',
    )
    if (old.length)
      await tx
        .deleteFrom(suggestions)
        .where(
          'id',
          'in',
          old.map(({ id }) => id),
        )
        .execute()
    const words = (each: { target: string; section: string; text: string }) =>
      JSON.stringify([each.target, each.section, each.text.toLowerCase()])
    const kept = rows.filter((row) => !old.includes(row))
    const known = new Set(kept.flatMap((row) => [row.id, words(row)]))
    for (const idea of ideas) {
      if (known.has(idea.id) || known.has(words(idea))) continue
      known.add(words(idea))
      const { id, target, section, text, support } = idea
      const resume = target === 'resume'
      await tx
        .insertInto(suggestions)
        .values({
          id,
          studyId,
          target,
          section,
          text,
          support,
          ...(!resume && recommendedColumns(idea)),
          ruleId: resume
            ? await suggestPeerRule(tx, { text, kind: idea.kind, section: idea.section }, id)
            : null,
          createdMs: Date.now(),
        })
        .execute()
    }
    // A rule nobody decided goes with its suggestion, unless another one still names it.
    const rules = old.flatMap(({ ruleId }) => ruleId ?? [])
    if (rules.length)
      await tx
        .deleteFrom('jobApplierLearningRules')
        .where('ruleId', 'in', rules)
        .where('origin', '=', 'peers')
        .where('status', '=', 'suggested')
        .where((e) =>
          e.not(
            e.exists(
              e
                .selectFrom('jobApplierPeerSuggestions as s')
                .select('s.id')
                .whereRef('s.ruleId', '=', 'jobApplierLearningRules.ruleId'),
            ),
          ),
        )
        .execute()
    return true
  })
}
