import { z } from 'zod'

export type Failure = {
  code?: 'quota' | 'signed_out'
  resumeAt?: number
  /** `possible` when a tool may have run. */
  effects?: 'possible'
}

const usedUp = [
  'usageLimitExceeded',
  'sessionBudgetExceeded',
  'apiKeySpendLimitExceeded',
  'projectSpendLimitExceeded',
  'organizationSpendLimitExceeded',
  'gatewaySpendLimitExceeded',
]
const httpFailure = z.record(z.string(), z.object({ httpStatusCode: z.literal(401) }))

/** Reads the app-server's structured `codexErrorInfo`. Its message text is never read. */
export function failureOf(error: unknown): Failure {
  const info = (error as { codexErrorInfo?: unknown } | null | undefined)?.codexErrorInfo
  if (typeof info === 'string' && usedUp.includes(info)) return { code: 'quota' }
  const refused = httpFailure.safeParse(info)
  if (info === 'unauthorized' || (refused.success && Object.keys(refused.data).length))
    return { code: 'signed_out' }
  return {}
}

const window = z.object({ usedPercent: z.number(), resetsAt: z.number().nullish() })
const limits = z.object({
  rateLimits: z.object({ primary: window.nullish(), secondary: window.nullish() }),
})

/**
 * From `account/rateLimits/read`: when the last used-up window resets, in epoch
 * milliseconds. Undefined unless every used-up window supplies a time.
 */
export function resetTime(response: unknown): number | undefined {
  const { data } = limits.safeParse(response)
  if (!data) return
  const { primary, secondary } = data.rateLimits
  const spent = [primary, secondary].filter((w) => w && w.usedPercent >= 100)
  const times = spent.flatMap((w) => (w?.resetsAt ? [w.resetsAt * 1000] : []))
  return times.length && times.length === spent.length ? Math.max(...times) : undefined
}
