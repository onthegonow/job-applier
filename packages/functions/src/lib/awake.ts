import { dlopen } from 'bun:ffi'

const uptimeRaw = 8

let clock: (() => number) | undefined
/** Milliseconds this Mac was awake. The timers and clocks of Bun and Node go on while it sleeps. */
function awakeMs() {
  if (process.platform !== 'darwin') return performance.now()
  if (!clock) {
    const { symbols } = dlopen('/usr/lib/libSystem.B.dylib', {
      clock_gettime_nsec_np: { args: ['i32'], returns: 'u64' },
    })
    clock = () => Number(symbols.clock_gettime_nsec_np(uptimeRaw)) / 1e6
  }
  return clock()
}

/**
 * Calls `end` once the Mac was awake for this long. `slept` says whether it was asleep for more
 * than a minute meanwhile, which breaks a connection that was open.
 */
export function awakeDeadline(
  ms: number,
  end: () => void,
  { awake, now } = { awake: awakeMs, now: Date.now },
) {
  const from = { awake: awake(), now: now() }
  const spent = () => awake() - from.awake
  const due = () => {
    const more = ms - spent()
    if (more > 1) timer = wait(more)
    else end()
  }
  // pikku-allow-timer: Bound one foreground child process. Its owner clears it when that ends.
  const wait = (left: number) => setTimeout(due, left)
  let timer = wait(ms)
  return {
    clear: () => clearTimeout(timer),
    slept: () => now() - from.now - spent() > 60_000,
  }
}
