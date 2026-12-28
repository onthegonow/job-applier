import { randomUUID } from 'node:crypto'
import { sql, type Kysely, type Selectable } from 'kysely'
import type { z } from 'zod'
import type { DB } from '#job-db/schema.gen.js'
import { BadRequestError, NotFoundError } from '#pikku/error'
import type { Rule } from '../learning/learning.schemas.js'
import { suggestPeerRule } from '../learning/suggest-rules.js'
import { taskQueue } from '../providers/task-queue.js'
import { readJobSearch } from './onboarding.js'
import {
  maxPeers,
  PeerProfile,
  PeerRead,
  PeerStudy,
  PeerSuggestion,
  picksToLearn,
  type PeerFound,
  type PeerLearnState,
  type PeerStudyDetail,
  type PeerStudyState,
  type PeerSuggestionDecision,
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
        count(sql<boolean>`p.vote = 1 and p.read_state = 'read'`).as('picks'),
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
    },
    canLearn: Number(row.picks) >= picksToLearn,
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

/** One study with its people and suggestions, as the page shows it. */
export async function readStudy(db: Db, studyId: string): Promise<z.infer<typeof PeerStudyDetail>> {
  const [row, people, ideas] = await Promise.all([
    studyRows(db).where('s.id', '=', studyId).executeTakeFirst(),
    db
      .selectFrom(profiles)
      .selectAll()
      .where('studyId', '=', studyId)
      .orderBy('vote', 'desc')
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
    suggestions: ideas.map((each) => PeerSuggestion.parse(each)),
    ownProfile: row.ownProfileJson !== null,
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
  rest: { learnRunId?: string; refusedRules?: number; problem?: string | null } = {},
) => change(db, studyId, { learnState, ...rest })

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
        Object.entries({ name, headline, location, company, companySize, industry }).filter(
          ([, text]) => text.trim(),
        ),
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
): Promise<PeerStudy> {
  const url = profileUrl(link)
  if (!url) throw new BadRequestError('Give the profile link as the study has it.')
  const { numUpdatedRows } = await db
    .updateTable(profiles)
    .set({ vote, ...(note !== undefined && { note }) })
    .where('studyId', '=', studyId)
    .where('url', '=', url)
    .executeTakeFirst()
  const study = await findStudy(db, studyId)
  if (!study) throw gone()
  if (!numUpdatedRows) throw new NotFoundError('This profile is not in the study.')
  return study
}

/** Records what the person did with a suggestion. */
export async function decideSuggestion(
  db: Db,
  { id, state }: z.infer<typeof PeerSuggestionDecision>,
): Promise<PeerSuggestion> {
  const row = await db
    .updateTable(suggestions)
    .set({ state })
    .where('id', '=', id)
    .returningAll()
    .executeTakeFirstOrThrow(() => new NotFoundError('This suggestion is no longer there.'))
  return PeerSuggestion.parse(row)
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
    .select(['runId', 'learnRunId'])
    .where('id', '=', studyId)
    .executeTakeFirst()
  if (!study) return false
  await db.transaction().execute(async (tx) => {
    await tx.deleteFrom(suggestions).where('studyId', '=', studyId).execute()
    await tx.deleteFrom(profiles).where('studyId', '=', studyId).execute()
    await tx.deleteFrom(studies).where('id', '=', studyId).execute()
  })
  const runs = [study.runId, study.learnRunId].filter((id) => id !== null)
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

/** Studies that wait for the person: examples without a vote, or a run that had to stop. */
export async function studiesForPerson(db: Db) {
  const rows = await studyRows(db).where('s.state', 'in', ['ready', 'needs_person']).execute()
  return rows.flatMap(({ id, state, runId, found, up, down }) =>
    state === 'needs_person' || (Number(found) && !Number(up) && !Number(down))
      ? [{ id, state: state as 'ready' | 'needs_person', runId }]
      : [],
  )
}

type NewSuggestion = { id: string; text: string; support: number } & (
  | { target: 'linkedin'; section: string; wording: string | null }
  | {
      target: 'resume'
      section: z.infer<typeof Rule>['section']
      kind: z.infer<typeof Rule>['kind']
    }
)

/**
 * Keeps what a learning run found, in place of what earlier runs suggested and the person has not
 * decided. A résumé preference also becomes a rule, switched off, and is decided once that rule was
 * switched on or off. Every ID comes from the run, so saving again changes nothing. False when the
 * study was deleted.
 */
export async function saveSuggestions(
  db: Db,
  studyId: string,
  ideas: NewSuggestion[],
  refusedRules: number,
): Promise<boolean> {
  const mine = new Set(ideas.map(({ id }) => id))
  return db.transaction().execute(async (tx) => {
    if (!(await setLearnState(tx, studyId, 'running', { refusedRules }))) return false
    const rows = await tx
      .selectFrom('jobApplierPeerSuggestions as s')
      .leftJoin('jobApplierLearningRules as r', 'r.ruleId', 's.ruleId')
      .select(['s.id', 's.target', 's.section', 's.text', 's.state', 's.ruleId', 'r.status'])
      .where('s.studyId', '=', studyId)
      .execute()
    const old = rows.filter(
      ({ id, state, status }) =>
        !mine.has(id) && state === 'suggested' && (status ?? 'suggested') === 'suggested',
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
          wording: resume ? null : idea.wording,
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
