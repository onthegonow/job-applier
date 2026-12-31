import type { TestContext } from 'node:test'

/** Two waits before another attempt run on plain timers. Pikku's, between a step's attempts, is
 * skipped, but not the 20 seconds after which a working step renews its claim. The one before a
 * taken file lock is tried again is ten times shorter, so that its attempts still outlast the work
 * of whoever holds it. */
export const withoutRetryDelays = (wait: typeof setTimeout) =>
  ((run: () => void, ms?: number, ...rest: []) => {
    if (!ms || ms < 250 || ms >= 20_000) return wait(run, ms, ...rest)
    const from = new Error().stack ?? ''
    if (ms >= 1000 && /workflow-step-retry/.test(from)) return wait(run, 1, ...rest)
    return wait(run, /retry_operation/.test(from) ? ms / 10 : ms, ...rest)
  }) as typeof setTimeout

export function skipRetryDelays(t: TestContext) {
  t.mock.method(globalThis, 'setTimeout', withoutRetryDelays(globalThis.setTimeout))
}
