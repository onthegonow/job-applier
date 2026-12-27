import { workInProgress, pauseState } from './pause.js'
import type { Store } from './outreach.js'

const receipts = 'jobApplierNotifyReceipts'

/**
 * Records that the Mac app has decided about these items and returns the ones that were new.
 * Only those may be shown. The row is written first, so an item is never shown twice, and one
 * whose notification was lost is not shown again.
 */
export async function claimNotices(db: Store, keys: string[], shown: boolean, now = Date.now()) {
  const unique = [...new Set(keys)]
  if (!unique.length) return { keys: [] }
  const fresh = await db
    .insertInto(receipts)
    .values(unique.map((itemKey) => ({ itemKey, shown: shown ? 1 : 0, decidedMs: now })))
    .onConflict((conflict) => conflict.column('itemKey').doNothing())
    .returning('itemKey')
    .execute()
  return { keys: fresh.map(({ itemKey }) => itemKey) }
}

/** What the menu-bar icon shows besides the Needs-you list. */
export async function menuState(db: Store) {
  // Only the person's own Pause. An update's hold is short and is not theirs to lift.
  const { person } = await pauseState({ kysely: db })
  const waiting = await db
    .selectFrom('jobApplierAssistantTasks')
    .select(({ fn }) => fn.countAll<number>().as('count'))
    .where('state', 'in', ['waiting', 'claimed'])
    .executeTakeFirstOrThrow()
  return { working: workInProgress(), waiting: Number(waiting.count), paused: person }
}
