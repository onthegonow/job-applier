const hour = 3600000
const day = 24 * hour
const history = 60 * day

/**
 * The oldest stretch of mail not checked yet, at most a day long, or null when there is none.
 * It starts an hour early, because Gmail can list a message late. Only a mailbox that was
 * never checked reaches back 60 days. A window never crosses the end of that first read, so all
 * of its mail either belongs to it or came later.
 */
export function nextWindow(
  { cursorMs, backfillUntil = null }: { cursorMs: number | null; backfillUntil?: number | null },
  until: number,
) {
  if (cursorMs !== null && cursorMs >= until) return null
  const start = cursorMs === null ? until - history : cursorMs - hour
  const first = backfillUntil !== null && (cursorMs ?? 0) < backfillUntil
  return { start, end: Math.min(start + day, until, first ? backfillUntil : until) }
}

/** How many windows are left, when no day needs more than one. */
export function windowsLeft(
  cursorMs: number | null,
  until: number,
  backfillUntil: number | null = null,
) {
  let count = 0
  for (;;) {
    const next = nextWindow({ cursorMs, backfillUntil }, until)
    if (!next) break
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
