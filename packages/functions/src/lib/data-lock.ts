import { join } from 'node:path'
import { openLockFile } from '../job-applier/storage.js'

/** `flock` flags, the same on macOS and Linux. */
const EXCLUSIVE_OR_FAIL = 2 | 4

const held = new Set<string>()

/**
 * Takes the data folder for this process, so no second server migrates or
 * writes the same data. It is an `flock` on a file of its own, which the system
 * drops when the process ends, crashes included.
 *
 * Not an SQLite lock: the packaged server picks its SQLite library after this
 * runs, and Bun refuses that once any database has been opened.
 */
export async function lockDataFolder(dir: string): Promise<void> {
  if (held.has(dir)) return
  const { dlopen } = await import('bun:ffi')
  const { symbols } = dlopen(
    process.platform === 'darwin' ? '/usr/lib/libSystem.B.dylib' : 'libc.so.6',
    { flock: { args: ['i32', 'i32'], returns: 'i32' } },
  )
  const file = openLockFile(join(dir, 'server.lock'))
  if (symbols.flock(file, EXCLUSIVE_OR_FAIL) !== 0) {
    throw new Error(`Another Job Applier server is already using ${dir}.`)
  }
  // Left open for as long as the process lives.
  held.add(dir)
}
