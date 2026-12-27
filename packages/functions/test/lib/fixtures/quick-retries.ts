import type { TestContext } from 'node:test'

/** Pikku waits between a step's attempts on a plain timer. Only that wait is skipped, not the
 * 20 seconds after which a working step renews its claim. */
export function skipRetryDelays(t: TestContext) {
  const wait = globalThis.setTimeout
  const quick = (run: () => void, ms?: number, ...rest: []) =>
    wait(
      run,
      ms && ms >= 1000 && ms < 20_000 && /workflow-step-retry/.test(new Error().stack ?? '')
        ? 1
        : ms,
      ...rest,
    )
  t.mock.method(globalThis, 'setTimeout', quick as typeof setTimeout)
}
