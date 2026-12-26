import { InMemoryWorkflowService } from '@pikku/core/services/in-memory-workflow'
import type { Kysely } from 'kysely'
import type { DB } from '#job-db/schema.gen.js'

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
