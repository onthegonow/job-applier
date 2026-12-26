import { mkdirSync } from 'node:fs'
import { join } from 'node:path'

let held: unknown

/**
 * Takes the data folder for this process, so no second server migrates or
 * writes the same data. It is an SQLite write lock on a file of its own, which
 * the system drops when the process ends, crashes included.
 */
export async function lockDataFolder(dir: string): Promise<void> {
  if (held) return
  const { Database } = await import('bun:sqlite')
  mkdirSync(dir, { recursive: true })
  const lock = new Database(join(dir, 'server.lock'))
  try {
    lock.run('PRAGMA locking_mode = EXCLUSIVE')
    lock.run('BEGIN EXCLUSIVE')
  } catch (cause) {
    lock.close()
    if ((cause as { code?: string }).code !== 'SQLITE_BUSY') throw cause
    throw new Error(`Another Job Applier server is already using ${dir}.`, { cause })
  }
  // Kept open and uncommitted for as long as the process lives.
  held = lock
}
