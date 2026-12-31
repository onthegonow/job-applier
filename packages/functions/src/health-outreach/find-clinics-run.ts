// What a search for clinics has done so far. Pikku's run is the only record of it, as for the
// search for jobs: each step's result says what it found, so nothing here keeps a state of its own.
import type { Kysely } from 'kysely'
import type { z } from 'zod'
import type { DB } from '#job-db/schema.gen.js'
import type { SingletonServices } from '#pikku/function'
import { releaseBrowser } from '../job-applier/outreach-run.js'
import { hasEnded } from '../lib/start-once.js'
import { taskQueue } from '../providers/task-queue.js'
import {
  type Candidate,
  ChosenClinics,
  type ClinicSearch,
  type ClinicStop,
  FindClinicsInput,
  FindClinicsResult,
  SaveClinicInput,
  SavedClinic,
  SavedContact,
  SavedDraft,
  TakeListInput,
  TakenList,
} from './find-clinics.schemas.js'
import type { HealthKind } from './prospects.schemas.js'

type Db = Kysely<DB>
type Runs = Pick<
  NonNullable<SingletonServices['workflowRunService']>,
  'listRuns' | 'getRun' | 'getRunSteps'
>
type Run = NonNullable<Awaited<ReturnType<Runs['getRun']>>>

export const clinicWork = {
  workflow: 'findClinics',
  key: 'health',
  again: 'when-finished',
} as const
const eventKey = (runId: string) => 'find-clinics:' + runId

/** The run and the ones it goes on from, oldest first. */
async function chainOf(runs: Runs, run: Run) {
  const chain = [run]
  for (let after = run.input?.after; after; after = chain[0].input?.after) {
    const earlier = await runs.getRun(String(after))
    if (!earlier) break
    chain.unshift(earlier)
  }
  return chain
}

type Added = ClinicSearch['added'][number]
async function progressOf(runs: Runs, chain: Run[]) {
  const lists = new Map<HealthKind, boolean>()
  const found = new Map<string, Candidate & { listed: boolean }>()
  const checked = new Map<string, Added | ClinicSearch['skipped'][number]>()
  let chosen: Candidate[] = []
  let linkedin: ClinicSearch['linkedin'] = null
  let current: string | null = null
  for (const run of chain) {
    linkedin = null
    current = null
    for (const { rpcName, data, result, status } of await runs.getRunSteps(run.id)) {
      const ended = status === 'succeeded'
      if (rpcName === 'askForClinics') {
        const asked = (data as { clinic?: Candidate } | undefined)?.clinic
        if (asked) current = asked.name
      }
      if (rpcName === 'takeClinicList' && (ended || status === 'failed')) {
        const { kind } = TakeListInput.pick({ kind: true }).parse(data)
        const list = ended ? TakenList.parse(result) : null
        lists.set(kind, !!list?.read)
        for (const each of list?.clinics ?? []) {
          const before = found.get(each.domain)
          // Another kind's results can be the ones that speak of GLP-1.
          found.set(each.domain, before ? { ...before, glp1: before.glp1 || each.glp1 } : each)
        }
      }
      if (rpcName === 'chooseClinics' && ended) chosen = ChosenClinics.parse(result).clinics
      const clinic = SaveClinicInput.pick({ clinic: true }).safeParse(data).data?.clinic
      if (!clinic) continue
      const { domain, name } = clinic
      if (rpcName === 'saveCheckedClinic' && status === 'failed')
        checked.set(domain, { name, reason: 'unreadable' })
      if (!ended) continue
      if (rpcName === 'saveCheckedClinic') {
        const { saved, reason, glp1, homeopathy, contact } = SavedClinic.parse(result)
        if (saved) checked.set(domain, { domain, name, glp1, homeopathy, contact, drafted: false })
        else if (reason) checked.set(domain, { name, reason })
      }
      const added = checked.get(domain)
      if (!added || !('domain' in added)) continue
      if (rpcName === 'saveClinicContact') {
        const { contact, stop } = SavedContact.parse(result)
        added.contact ||= contact
        linkedin ??= stop
      }
      if (rpcName === 'saveClinicDraft') added.drafted = SavedDraft.parse(result).drafted
    }
  }
  const all = [...checked.values()]
  return {
    ...{ lists, found, checked, chosen, linkedin, current },
    added: all.flatMap((each) => ('domain' in each ? [each] : [])),
    skipped: all.flatMap((each) => ('reason' in each ? [each] : [])),
  }
}
type Progress = Awaited<ReturnType<typeof progressOf>>

const count = (many: number, one: string, more: string) => `${many} ${many === 1 ? one : more}`
const stops: Record<ClinicStop, string> = {
  browser: 'No browser could be used. Check it under Settings, then search again.',
  assistant: 'The assistant could not go on. Check it under Settings, then search again.',
}
const linkedInStops: Record<NonNullable<ClinicSearch['linkedin']>, string> = {
  sign_in: 'No browser is signed in to LinkedIn, so it was not read any more.',
  limit: 'LinkedIn asked for a pause or a check, so it was not read any more.',
  assistant: 'The assistant could not read LinkedIn.',
}
function summaryOf(city: string, progress: Progress, stop: ClinicStop | null) {
  const { added, skipped, lists, linkedin } = progress
  const homeopathic = added.filter(({ homeopathy }) => homeopathy === 'found').length
  const proposed = added.filter(({ homeopathy }) => homeopathy !== 'found')
  const glp1 = proposed.filter((each) => each.glp1 === 'yes').length
  const unread = [...lists.values()].filter((read) => !read).length
  return [
    `Clinics in ${city}: ${count(proposed.length, 'new clinic', 'new clinics')}, ${glp1} with GLP-1.`,
    ...(homeopathic
      ? [`${count(homeopathic, 'clinic offers', 'clinics offer')} homeopathy and got no message.`]
      : []),
    ...(skipped.length ? [`${count(skipped.length, 'website', 'websites')} did not fit.`] : []),
    ...(unread ? [`${count(unread, 'kind', 'kinds')} could not be searched.`] : []),
    ...(linkedin ? [linkedInStops[linkedin]] : []),
    ...(stop ? [stops[stop]] : []),
  ].join(' ')
}

/** The search as this run and the ones before it left it. */
export async function readRun(runs: Runs, run: Run): Promise<ClinicSearch> {
  const chain = await chainOf(runs, run)
  const progress = await progressOf(runs, chain)
  const { lists, found, checked, chosen, added, skipped, linkedin, current } = progress
  const input = FindClinicsInput.parse(run.input)
  const { city, kinds, limit, pitch } = input
  const ended = hasEnded(run.status)
  const output = run.status === 'completed' ? FindClinicsResult.safeParse(run.output).data : null
  const stop = output?.stop ?? null
  const steps = ended ? [] : await runs.getRunSteps(run.id)
  const read = [...lists.values()].some(Boolean)
  return {
    ...{ runId: run.id, city, kinds, limit, pitch, added, skipped, stop, linkedin },
    state: !ended
      ? 'running'
      : output && stop
        ? 'needs_person'
        : output && (read || added.length)
          ? 'done'
          : 'failed',
    waiting:
      !ended && (run.status !== 'running' || !steps.some((s) => s.rpcName === 'planClinicSearch')),
    startedAt: new Date(chain[0].createdAt).getTime(),
    endedAt: ended ? new Date(run.updatedAt).getTime() : null,
    current: ended ? null : current,
    found: found.size,
    alreadyListed: [...found.values()].filter(({ listed }) => listed).length,
    toCheck: new Set([...checked.keys(), ...chosen.map(({ domain }) => domain)]).size,
    checked: checked.size,
    unread: [...lists].flatMap(([kind, read]) => (read ? [] : [kind])),
    summary: summaryOf(city, progress, stop),
  }
}

/** The newest search, or null. */
export async function newestRun(runs: Runs) {
  const [run] = await runs.listRuns({ workflowName: clinicWork.workflow, limit: 1 })
  return run ?? null
}

async function progressAt(runs: Runs, runId: string) {
  const run = await runs.getRun(runId)
  if (!run) throw new Error('This run is gone.')
  const { city } = FindClinicsInput.parse(run.input)
  return { city, progress: await progressOf(runs, await chainOf(runs, run)) }
}

/** The kinds that no run of this search has read the results for. */
export async function kindsLeft(runs: Runs, runId: string, kinds: HealthKind[]) {
  const { lists } = (await progressAt(runs, runId)).progress
  return kinds.filter((kind) => !lists.get(kind))
}

/** The clinics to check now: none that is listed or was checked, and GLP-1 prescribers first. */
export async function clinicsToCheck(db: Db, runs: Runs, runId: string, limit: number) {
  const { found, checked } = (await progressAt(runs, runId)).progress
  const rows = await db.selectFrom('jobApplierHealthProspects').select('domain').execute()
  const listed = new Set(rows.map(({ domain }) => domain))
  return [...found.values()]
    .filter(({ domain }) => !listed.has(domain) && !checked.has(domain))
    .map(({ listed: _listed, ...clinic }) => clinic)
    .sort((a, b) => Number(b.glp1) - Number(a.glp1))
    .slice(0, Math.max(0, limit - checked.size))
}

/** Withdraws what the run still asks for, deletes its answers and gives the browser back. */
export async function leaveBrowser(db: Db, runId: string) {
  const queue = taskQueue(db)
  const tasks = db.selectFrom('jobApplierAssistantTasks').select('taskId')
  for (const { taskId } of await tasks.where('runId', '=', runId).execute())
    await queue.clear(taskId)
  await releaseBrowser(db, runId)
}

/** Tells the main thread and the tray how a search ended, once. */
export async function announce(
  db: Db,
  runs: Runs,
  runId: string,
  stop: ClinicStop | null,
  more = '',
) {
  const { city, progress } = await progressAt(runs, runId)
  await db
    .insertInto('jobApplierEvents')
    .values({
      ...{ eventKey: eventKey(runId), jobId: null, kind: clinicWork.workflow },
      ...{ summary: summaryOf(city, progress, stop) + more, occurredAt: Date.now() },
    })
    .onConflict((c) => c.column('eventKey').doNothing())
    .execute()
  return { added: progress.added.length }
}

/** How often a search that was cut off goes on by itself. */
const mostTries = 3

/** A search whose run failed without telling anyone, and what to go on with. Null when none did. */
export async function cutOffSearch(db: Db, runs: Runs) {
  const run = await newestRun(runs)
  if (!run || run.status !== 'failed') return null
  const told = await db
    .selectFrom('jobApplierEvents')
    .select('eventKey')
    .where('eventKey', '=', eventKey(run.id))
    .executeTakeFirst()
  if (told) return null
  const chain = await chainOf(runs, run)
  const input = FindClinicsInput.parse(run.input)
  return { run, again: chain.length < mostTries ? { ...input, after: run.id } : null }
}
