import type { TaskState } from './contract.js'

/** How long a run waits before it asks again, when the assistant gives no reset time. */
export const usageLimitBackoffMs = 60 * 60_000
/** How often one piece of work is asked again after a limit, before the run fails with it. */
const usageLimitRounds = [1, 2, 3, 4, 5]
/** Added to a reset time, so the assistant's own clock has passed it too. */
const afterResetMs = 60_000

/**
 * Whether a usage limit stopped a task before it did anything, how long to wait before the same
 * work is asked again, and the rounds a workflow may go through. Work that may have changed
 * something outside is never limited here, so nothing repeats it.
 */
export function limitWait(
  task: TaskState,
  now = Date.now(),
): { limited: boolean; wait: string; rounds: number[] } {
  if (task.state !== 'failed' || task.error.code !== 'quota' || task.error.effects !== 'none')
    return { limited: false, wait: '0s', rounds: [] }
  const { resumeAt } = task.error
  const ms =
    resumeAt === undefined ? usageLimitBackoffMs : Math.max(resumeAt - now, 0) + afterResetMs
  return {
    limited: true,
    wait: `${Math.ceil(ms / 1000)}s`,
    rounds: usageLimitRounds,
  }
}
