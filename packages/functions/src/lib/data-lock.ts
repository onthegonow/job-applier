import { mkdirSync, openSync, closeSync } from 'node:fs'
import { join } from 'node:path'

/** `flock` flags, the same on macOS and Linux. */
const EXCLUSIVE_OR_FAIL = 2 | 4

let held = false

/**
 * Takes the data folder for this process, so no second server migrates or
 * writes the same data. It is an `flock` on a file of its own, which the system
 * drops when the process ends, crashes included.
 *
 * Not an SQLite lock: the packaged server picks its SQLite library after this
 * runs, and Bun refuses that once any database has been opened.
 */
export async function lockDataFolder(dir: string): Promise<void> {
  if (held) return
  const { dlopen } = await import('bun:ffi')
  const { symbols } = dlopen(
    process.platform === 'darwin' ? '/usr/lib/libSystem.B.dylib' : 'libc.so.6',
    { flock: { args: ['i32', 'i32'], returns: 'i32' } },
  )
  mkdirSync(dir, { recursive: true })
  // Node opens files close-on-exec, so programs the server starts do not keep it.
  const file = openSync(join(dir, 'server.lock'), 'a')
  if (symbols.flock(file, EXCLUSIVE_OR_FAIL) !== 0) {
    closeSync(file)
    throw new Error(`Another Job Applier server is already using ${dir}.`)
  }
  // Left open for as long as the process lives.
  held = true
}
