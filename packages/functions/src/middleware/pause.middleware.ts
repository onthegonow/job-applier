import { WorkflowSuspendedException } from '@pikku/core/workflow'
import { addGlobalMiddleware, pikkuMiddleware } from '#pikku/middleware'
import { HELD, beginWork, isPaused, resumeHeldRuns } from '../job-applier/pause.js'

const reason = 'Work is paused'
const gated = new WeakSet<object>()

/**
 * Stops new work while the app is paused, and never touches a step that has started. A schedule
 * is skipped with Pikku's own `skip`. A workflow run is suspended between two steps, before the
 * next one is claimed, so a step with `retries: 0` keeps its one attempt.
 */
export const pauseGate = pikkuMiddleware({
  name: 'pauseGate',
  description: 'Keeps schedules and workflow steps from starting while the app is paused.',
  func: async (
    { kysely, logger, workflowService, workflowRunService },
    { scheduledTask, workflow },
    next,
  ) => {
    // A host without a database, such as a unit test, has no Pause to read.
    if (!kysely) return next()
    const services = { kysely, workflowService, workflowRunService }
    if (scheduledTask) {
      const done = beginWork()
      try {
        if (await isPaused(services)) scheduledTask.skip(reason)
        // Runs held by a pause that lapsed, or by a process that died before waking them.
        await resumeHeldRuns(services).catch((error: unknown) =>
          logger.warn('Held work will be looked for again on the next schedule.', error as Error),
        )
        await next()
      } finally {
        done()
      }
      return
    }
    if (workflow && !gated.has(workflow)) {
      gated.add(workflow)
      let held = false
      const gate = async <T>(start: () => Promise<T>) => {
        const done = beginWork()
        try {
          // A failed read holds the run too: it can wait, and a step begun during an update cannot.
          // Once held it stays held, or a workflow's own `catch` could settle the run as failed.
          held ||= await isPaused(services).catch((error: unknown) => {
            logger.warn('Could not read Pause, so this step waits.', error as Error)
            return true
          })
          if (held) throw new WorkflowSuspendedException(workflow.runId, reason, HELD)
          return await start()
        } finally {
          done()
        }
      }
      // `waitFor` runs a function of its own, which may claim work.
      const { do: run, waitFor } = workflow
      workflow.do = ((...step: Parameters<typeof run>) =>
        gate(() => run(...step))) as typeof workflow.do
      workflow.waitFor = ((...step: Parameters<typeof waitFor>) =>
        gate(() => waitFor(...step))) as typeof workflow.waitFor
    }
    await next()
  },
})

addGlobalMiddleware([pauseGate])
