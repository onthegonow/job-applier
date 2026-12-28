import type { TestContext } from 'node:test'

/** Pikku waits between a step's attempts on a plain timer. Only that wait is skipped, not the
 * 20 seconds after which a working step renews its claim. */
export const withoutRetryDelays = (wait: typeof setTimeout) =>
  ((run: () => void, ms?: number, ...rest: []) =>
    wait(
      run,
      ms && ms >= 1000 && ms < 20_000 && /workflow-step-retry/.test(new Error().stack ?? '')
        ? 1
        : ms,
      ...rest,
    )) as typeof setTimeout

export function skipRetryDelays(t: TestContext) {
  t.mock.method(globalThis, 'setTimeout', withoutRetryDelays(globalThis.setTimeout))
}
