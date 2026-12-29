import type { z } from 'zod'
import { changesOutside, unreachable, type Capability, type TaskError } from './contract.js'

export type NextStep =
  | { do: 'retry'; delayMs: number }
  | { do: 'repair' }
  | { do: 'pause'; until: number | null }
  | { do: 'ask_user' }
  | { do: 'mark_uncertain' }
  | { do: 'stop' }

const retryDelaysMs = [5000, 30000]

export function nextStep(
  error: TaskError,
  run: { capability: z.infer<typeof Capability>; attempt: number; repaired: boolean },
): NextStep {
  const pause: NextStep = { do: 'pause', until: error.resumeAt ?? null }

  // Something may already have happened, so nothing may repeat it. A wake event carries an
  // ID and is acknowledged, so it alone is safe to send again.
  if (error.effects === 'possible' && run.capability !== 'lead.wake') {
    return { do: 'mark_uncertain' }
  }

  // Outside-changing work is settled here, so nothing below can repeat it.
  if (changesOutside(run.capability)) {
    if (error.code === 'unknown_outcome') return { do: 'mark_uncertain' }
    if (error.code === 'cancelled') return { do: 'stop' }
    if (error.code === 'quota' || error.code === 'signed_out') return pause
    return { do: 'ask_user' }
  }

  switch (error.code) {
    case 'timeout':
    case 'interrupted': {
      const delayMs = retryDelaysMs[run.attempt - 1]
      return delayMs === undefined ? { do: 'stop' } : { do: 'retry', delayMs }
    }
    case 'invalid_output':
      return run.repaired ? { do: 'stop' } : { do: 'repair' }
    case 'quota':
    case 'signed_out':
      return pause
    case 'needs_user':
    case 'unavailable':
    case 'no_browser':
      return { do: 'ask_user' }
    case 'unknown_outcome':
      return { do: 'mark_uncertain' }
    case 'cancelled':
      return { do: 'stop' }
  }
}

/** How often an assistant may fail at the same work before only the person can ask again. */
export const mostTries = 3
const pause = 60 * 60_000

type Try = { ended: number; message?: string | null }
/** False for a try that never reached the assistant, because the Mac was asleep or offline. */
export const workedOn = ({ message }: Try) => message !== unreachable

/** Whether work that got no answer may be asked for again by itself now. */
export const askedAgain = (tries: Try[]) =>
  tries.filter(workedOn).length < mostTries &&
  Math.max(...tries.map(({ ended }) => ended)) + pause < Date.now()
