import { WorkflowSuspendedException } from '@pikku/core/workflow'
import { addGlobalMiddleware, pikkuMiddleware } from '#pikku/middleware'
import { HELD, beginWork, isPaused, noteHeldRun, resumeHeldRuns } from '../job-applier/pause.js'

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
      const start = workflow.do
      const gate = async (...step: Parameters<typeof start>) => {
        const done = beginWork()
        try {
          // A failed read holds the run too: it can wait, and a step begun during an update cannot.
          const paused = await isPaused(services).catch((error: unknown) => {
            logger.warn('Could not read Pause, so this step waits.', error as Error)
            return true
          })
          if (paused) {
            noteHeldRun()
            throw new WorkflowSuspendedException(workflow.runId, reason, HELD)
          }
          return await start(...step)
        } finally {
          done()
        }
      }
      workflow.do = gate as typeof start
    }
    await next()
  },
})

addGlobalMiddleware([pauseGate])
