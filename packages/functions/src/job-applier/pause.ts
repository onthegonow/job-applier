import { KyselyLeaseService } from '@pikku/kysely'
import type { SingletonServices } from '#pikku/function'

// One Pause for the whole app. It has two holders. The person's is a stored row and lasts until
// they lift it. An update's is a Pikku lease, so it lapses by itself if the Mac app dies half-way.
// Either one stops schedules and workflow steps from starting; see `pause.middleware.ts`.
const lease = { key: 'job-applier:update', holder: 'mac-app' }
/** The Mac app renews its hold every few seconds. This is how long a dead one lasts. */
const updateHoldMs = 5 * 60_000
/** Marks a run that stopped between two steps because work was paused. */
export const HELD = 'JOB_APPLIER_PAUSED'
const page = 100

type Db = Pick<SingletonServices, 'kysely'>
type Runs = Pick<SingletonServices, 'kysely' | 'workflowService' | 'workflowRunService'>

const leases = (kysely: Db['kysely']) =>
  new KyselyLeaseService(kysely as unknown as ConstructorParameters<typeof KyselyLeaseService>[0])

export async function pauseState({ kysely }: Db) {
  const person = await kysely.selectFrom('jobApplierPause').select('id').executeTakeFirst()
  const update = await leases(kysely).get(lease.key)
  return { person: Boolean(person), update: Boolean(update) }
}

export async function isPaused(services: Db) {
  const { person, update } = await pauseState(services)
  return person || update
}

let working = 0
// A run held before this process started may still wait, so the first look always happens.
let mayBeHeld = true

/**
 * Counts a piece of work until the returned function is called. Call it before `isPaused`: then
 * whoever pauses first and counts second either sees the work or has already stopped it.
 */
export function beginWork() {
  working++
  let open = true
  return () => {
    if (open) working--
    open = false
  }
}
/** Workflow steps and schedules running now. All of them run in this process. */
export const workInProgress = () => working

export const noteHeldRun = () => {
  mayBeHeld = true
}

/**
 * Wakes the runs that Pause held, unless work is still paused. A run goes back to `running` before
 * it is resumed, so if this dies in between Pikku's own recovery finds it.
 */
export async function resumeHeldRuns(services: Runs) {
  const { workflowService, workflowRunService } = services
  if (!mayBeHeld || !workflowService || !workflowRunService) return
  if (await isPaused(services)) return
  mayBeHeld = false
  try {
    const held: string[] = []
    for (let offset = 0; ; offset += page) {
      const runs = await workflowRunService.listRuns({ status: 'suspended', limit: page, offset })
      held.push(...runs.filter((run) => run.error?.code === HELD).map((run) => run.id))
      if (runs.length < page) break
    }
    for (const id of held) {
      await workflowService.updateRunStatus(id, 'running')
      await workflowService.resumeWorkflow(id)
    }
  } catch (error) {
    mayBeHeld = true
    throw error
  }
}

export async function setPersonPause(services: Runs, paused: boolean) {
  const { kysely } = services
  if (paused)
    await kysely
      .insertInto('jobApplierPause')
      .values({ id: 1, pausedMs: Date.now() })
      .onConflict((conflict) => conflict.column('id').doNothing())
      .execute()
  else {
    await kysely.deleteFrom('jobApplierPause').execute()
    await resumeHeldRuns(services)
  }
}

/** Starts or renews the update's hold. Only after this is the count of running work final. */
export async function holdForUpdate({ kysely }: Db) {
  return Boolean(await leases(kysely).acquire(lease.key, lease.holder, updateHoldMs))
}

/** Lifts the update's hold. The person's own Pause stays. */
export async function releaseUpdate(services: Runs) {
  const service = leases(services.kysely)
  const held = await service.get(lease.key)
  if (held) await service.release(held)
  await resumeHeldRuns(services)
}
