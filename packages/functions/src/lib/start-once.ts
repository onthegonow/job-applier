import { createHash } from 'node:crypto'
import type { SingletonServices } from '#pikku/function'

type Workflows = NonNullable<SingletonServices['workflowService']>
type WorkflowStatus = NonNullable<Awaited<ReturnType<Workflows['getRun']>>>['status']

// Everything else, including suspended and compensating, can still move. `cancelled` is here because
// Pikku never resumes such a run, but a step it was in may still be working.
const ended: ReadonlySet<WorkflowStatus> = new Set<WorkflowStatus>([
  'completed',
  'failed',
  'cancelled',
  'compensated',
  'compensation_failed',
])

/** Whether a run can no longer act. One held by Pause is suspended, so it has not ended. */
export const hasEnded = (status: WorkflowStatus) => ended.has(status)

/**
 * Options for `rpc.startWorkflow`. Pikku passes `runId` through, but its generated type leaves it
 * out and refuses an object that shares none of its fields. Naming `startNode`, which is never
 * set, makes this fit without a cast.
 */
type StartOptions = { runId: string; startNode?: undefined }

/** The same workflow, key and previous run always give the same ID. */
const nextRunId = (workflow: string, key: string, previous: string) =>
  createHash('sha256')
    .update(JSON.stringify([workflow, key, previous]))
    .digest('hex')

/**
 * Find the run that already has this saved work, or the ID to start it with. The handler starts it,
 * because Pikku must see the workflow's name there (PKU942):
 *
 *   const next = await nextRun({ kysely, workflowService }, { workflow: 'x', key, again })
 *   if (next.start) {
 *     try { await rpc.startWorkflow('x', input, next.start) }
 *     catch (error) { if (!(await workflowService.getRun(next.runId))) throw error }
 *   }
 *
 * Callers at the same moment get the same ID, so Pikku creates one run. The catch covers the
 * caller that lost, and a run that was created and then failed: read its status for the outcome.
 *
 * A run that has not ended (running, waiting, suspended or compensating) is always returned.
 * Once it has ended, `again: 'never'` still returns it and `'when-finished'` gives a new ID.
 *
 * A saved run that Pikku no longer has already ran and was deleted, for example by `clearRuns`. So
 * `'never'` returns its ID, which `getRun` will not find, and `'when-finished'` starts again. A run
 * is saved by the first call that finds it. One deleted before any such call leaves no trace.
 *
 * Never cancel a run that has outside effects. It counts as ended at once, while its step may still
 * be working, so `'when-finished'` could start a second copy beside it.
 *
 * Joining a running workflow can miss work saved after it read its data. Such a workflow must check
 * for new work as its last step.
 *
 * `key` names the work within its workflow, such as `inbox:<mailbox>`. Keep it stable. Another
 * workflow can use the same key for its own runs.
 *
 * Do NOT call this, or start the run, inside a database transaction. Commit the work first. Pikku
 * saves runs on its own connection, so the run would outlive a rollback, and with SQLite's single
 * connection the two would wait for each other forever. Passing a transaction as `kysely` throws.
 * Passing the outer `kysely` from inside one cannot be detected and hangs.
 */
export async function nextRun(
  services: Pick<SingletonServices, 'kysely' | 'workflowService'>,
  work: { workflow: string; key: string; again: 'never' | 'when-finished' },
): Promise<{ runId: string; start?: StartOptions }> {
  const { kysely, workflowService } = services
  const { workflow, key, again } = work
  if (!workflowService) throw new Error('nextRun needs the workflow service')
  if (kysely.isTransaction)
    throw new Error('nextRun cannot run inside a database transaction. Commit first.')

  // Each workflow has its own row, so two that use one key never see each other's runs.
  const runKey = JSON.stringify([workflow, key])
  const saved = (
    await kysely
      .selectFrom('jobApplierRunKeys')
      .select('runId')
      .where('runKey', '=', runKey)
      .executeTakeFirst()
  )?.runId

  // Follow the IDs past ended runs. A run started since the last save is on this path.
  let runId = saved ?? nextRunId(workflow, key, '')
  let run = await workflowService.getRun(runId)
  if (!run && saved) {
    runId = nextRunId(workflow, key, saved)
    run = await workflowService.getRun(runId)
    if (!run && again === 'never') return { runId: saved }
  }
  let found = run?.id
  while (run && hasEnded(run.status)) {
    const id = nextRunId(workflow, key, runId)
    const later = await workflowService.getRun(id)
    if (!later && again === 'never') break
    runId = id
    run = later
    found = later?.id ?? found
  }

  // Save only a run that exists. An ID saved before its start would look like a deleted run to the
  // next caller, who would move on and start a duplicate. A slower caller must not replace a newer
  // run, so only the run read above is replaced.
  if (found && found !== saved)
    await kysely
      .insertInto('jobApplierRunKeys')
      .values({ runKey, runId: found })
      .onConflict((conflict) =>
        conflict
          .column('runKey')
          .doUpdateSet({ runId: found })
          .where('jobApplierRunKeys.runId', '=', saved ?? ''),
      )
      .execute()

  return run ? { runId } : { runId, start: { runId } }
}
