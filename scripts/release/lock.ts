// One release at a time is made on this Mac, and the heavy checks of every checkout wait for it.
// `verify` and the scenarios load this, so it needs nothing that Pikku generates.
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, openSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

// The privacy check looks for the name of the folder around a checkout, so that name is a short one.
export const cache = join(homedir(), 'Library/Caches/job-applier-build/mac')
const lockOf = (folder: string) => join(folder, 'release.lock')

/** One release at a time has the checkout. Held until this command ends, however it ends. Call it once. */
export function holdCheckout(say: (text: string) => void, folder = cache) {
  mkdirSync(folder, { recursive: true })
  const file = openSync(lockOf(folder), 'a')
  const lock = (...limit: string[]) =>
    spawnSync('/usr/bin/lockf', ['-s', ...limit, '3'], { stdio: ['ignore', 'pipe', 'pipe', file] })
      .status === 0
  if (lock('-t', '0')) return
  say('Another release is being made on this Mac. Waiting for it to end')
  if (!lock()) throw new Error('Could not wait for the other release.')
}

/** Returns once no release is being made on this Mac. It takes nothing, so a release never waits for it. */
export function waitForRelease(say: (text: string) => void, folder = cache) {
  if (!existsSync(lockOf(folder))) return
  const free = (...limit: string[]) =>
    spawnSync('/usr/bin/lockf', ['-k', '-s', ...limit, lockOf(folder), '/usr/bin/true']).status ===
    0
  if (free('-t', '0')) return
  say('A release is being made on this Mac. Waiting for it to end')
  free()
}
