import assert from 'node:assert/strict'

/** Waits for something the app does by itself. */
// TIMING-TEMP
export const spent = new Map<string, number>()
export const mark = (what: string, since: number) =>
  void spent.set(what, (spent.get(what) ?? 0) + performance.now() - since)
export const report = (name: string) => {
  const all = [...spent].sort(([, a], [, b]) => b - a).slice(0, 12)
  console.log('TIMING ' + name + ' ' + all.map(([k, v]) => k + '=' + v.toFixed(0)).join('; '))
  spent.clear()
}
export async function until<T>(what: string, read: () => T | Promise<T>, ms = 4000) {
  const pause = () => new Promise((resolve) => setTimeout(resolve, 5))
  const since = performance.now()
  for (const end = Date.now() + ms; Date.now() < end; await pause()) {
    const value = await read()
    if (value) {
      mark('until ' + what.replace(/[0-9a-f-]{20,}/, 'ID'), since)
      return value as Exclude<T, undefined | false | null | 0 | ''>
    }
  }
  return assert.fail('Timed out waiting for ' + what)
}
