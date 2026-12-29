import { InMemoryWorkflowService } from '@pikku/core/services/in-memory-workflow'
import { sql, type Kysely } from 'kysely'
import type { DB } from '#job-db/schema.gen.js'

/**
 * Lets other programs use the database file beside the app, such as a backup. With WAL they can read
 * while the app writes, and another writer is waited for, up to five seconds. Pikku opens the app's
 * one connection without a setting for either. The app also starts when the switch fails.
 */
export async function shareDatabase(
  kysely: Kysely<DB>,
  logger: { warn: (message: string) => void },
) {
  // First, because the switch itself needs the file alone for a moment.
  await sql`pragma busy_timeout=5000`.execute(kysely)
  try {
    const { rows } = await sql<{ journalMode: string }>`pragma journal_mode=wal`.execute(kysely)
    if (rows[0]?.journalMode === 'wal') return
    logger.warn(
      `The database stays in ${rows[0]?.journalMode} mode, so readers can hold up a save.`,
    )
  } catch (error) {
    logger.warn(`The database could not be switched to WAL: ${(error as Error).message}`)
  }
}

const message =
  'Job Applier cannot save its work, so it did not start. Your data has not been changed.'

/**
 * The packaged server only warns and carries on in memory when it cannot set up
 * saved workflows or leases, which would lose work on the next restart.
 */
export async function assertDurableStorage(
  services: { workflowService?: unknown; kysely: Kysely<DB> },
  packaged: boolean,
): Promise<void> {
  if (!packaged) return
  const { workflowService, kysely } = services
  if (!workflowService || workflowService instanceof InMemoryWorkflowService)
    throw new Error(message)
  try {
    await kysely.selectFrom('pikkuLease').select('key').limit(1).execute()
  } catch (cause) {
    throw new Error(message, { cause })
  }
}
