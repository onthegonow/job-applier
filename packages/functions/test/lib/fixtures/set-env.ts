import type { TestContext } from 'node:test'

type Values = Record<string, string | undefined>
const originals = new WeakMap<TestContext, Values>()

/** Sets variables for one test. `after` hooks run in the order they were added, so when a test sets
 * the same one twice only the value from before the test is put back, never the one in between. */
export function setEnv(t: TestContext, values: Record<string, string>) {
  let before = originals.get(t)
  if (!before) {
    const first: Values = {}
    before = first
    originals.set(t, first)
    t.after(() => {
      for (const [name, value] of Object.entries(first))
        if (value === undefined) delete process.env[name]
        else process.env[name] = value
    })
  }
  for (const [name, value] of Object.entries(values)) {
    if (!Object.hasOwn(before, name)) before[name] = process.env[name]
    process.env[name] = value
  }
}
