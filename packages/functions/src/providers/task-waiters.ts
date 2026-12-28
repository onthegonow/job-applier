import type { SingletonServices } from '#pikku/function'
import { taskEnded } from '../wirings/text-task.workflow.js'
import { taskQueue } from './task-queue.js'

type Services = Pick<SingletonServices, 'kysely' | 'workflowService' | 'logger'>

/**
 * Lets every run whose task has ended go on at once. Call it after anything that can end a task.
 * Pikku refuses a second answer, and one to a run that already went on. When this is lost, the
 * run's backup answers instead.
 */
export async function tellWaiters({ kysely, workflowService, logger }: Services) {
  if (!workflowService) return
  const queue = taskQueue(kysely)
  // What ended the task is saved already, so nothing here may fail the call that saved it.
  const missed = (error: unknown) =>
    logger.warn('A run may not know that its task ended. Its backup lets it go on.', error as Error)
  for (const { taskId, waiterRunId } of await queue.untold().catch((e) => (missed(e), []))) {
    await workflowService.approveStep(waiterRunId, taskEnded, { ended: true }).catch(missed)
    await queue.told(taskId, waiterRunId).catch(missed)
  }
}
