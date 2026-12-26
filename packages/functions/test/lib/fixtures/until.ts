import assert from 'node:assert/strict'

/** Waits for something the app does by itself. */
export async function until<T>(what: string, read: () => T | Promise<T>, ms = 4000) {
  const pause = () => new Promise((resolve) => setTimeout(resolve, 5))
  for (const end = Date.now() + ms; Date.now() < end; await pause()) {
    const value = await read()
    if (value) return value as Exclude<T, undefined | false | null | 0 | ''>
  }
  return assert.fail('Timed out waiting for ' + what)
}
