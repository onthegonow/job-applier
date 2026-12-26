const hour = 3600000
const day = 24 * hour
const history = 60 * day

/**
 * The oldest stretch of mail not checked yet, at most a day long, or null when there is none.
 * It starts an hour early, because Gmail can list a message late. Only a mailbox that was
 * never checked reaches back 60 days.
 */
export function nextWindow({ cursorMs }: { cursorMs: number | null }, until: number) {
  if (cursorMs !== null && cursorMs >= until) return null
  const start = cursorMs === null ? until - history : cursorMs - hour
  return { start, end: Math.min(start + day, until) }
}

/** How many windows are left, when no day needs more than one. */
export function windowsLeft(cursorMs: number | null, until: number) {
  let count = 0
  for (let next = nextWindow({ cursorMs }, until); next; next = nextWindow({ cursorMs }, until)) {
    count++
    cursorMs = next.end
  }
  return count
}

type Checkpoint = { cursorMs: number; lastAttempt: number; lastError: string | null }

/** `continue` finishes a check that ran out of turns. `start` is the next automatic one. */
export function checkDue(
  row: Checkpoint | undefined,
  { enabled, hours }: { enabled: boolean; hours: number },
  now: number,
): 'continue' | 'start' | null {
  if (row && !row.lastError && row.lastAttempt && row.cursorMs < row.lastAttempt) return 'continue'
  if (!enabled) return null
  if (!row) return 'start'
  if (row.lastError && row.lastAttempt > now - hour / 2) return null
  return row.cursorMs <= now - hours * hour ? 'start' : null
}
