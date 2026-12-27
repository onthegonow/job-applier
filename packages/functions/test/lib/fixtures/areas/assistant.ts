// The assistant, the main thread, the action list, setup and updates: what a tracker holds after
// its first days. More than a third of the tasks were cancelled, most of them never claimed.
import type { Kysely } from 'kysely'
import type { DB } from '#job-db/schema.gen.js'
import { saveJobSearch } from '../../../../src/job-applier/onboarding.js'
import { jobIds, start } from './applications.js'

export const mainThread = '00000000-0000-4000-8000-0000000000a1'
export async function seedAssistant(db: Kysely<DB>) {
  const minute = 60_000
  await db
    .insertInto('jobApplierAssistantTasks')
    .values(
      Array.from({ length: 22 }, (_, i) => {
        const answered = i < 12
        const at = start + i * minute
        return {
          taskId: `00000000-0000-4000-8000-0000000002${10 + i}`,
          provider: i % 11 ? 'claude' : 'codex',
          runId: i % 2 ? 'run-' + i : null,
          kind: i < 14 ? 'text' : i < 18 ? 'connector.gmail.read' : 'browser.read',
          state: answered ? ('answered' as const) : ('cancelled' as const),
          // Neither a prompt nor an answer stays once a task is over.
          ...{ prompt: null, answerSchema: null, answer: null, deadlineMs: 10 * minute },
          claims: answered ? 1 : 0,
          claimMs: answered ? at + minute : null,
          claimSession: answered ? mainThread : null,
          ...{ createdMs: at, updatedMs: at + 2 * minute },
        }
      }),
    )
    .execute()
  await db
    .insertInto('jobApplierMainThread')
    .values({
      ...{ id: 1, cursor: 'synthetic', assistant: 'claude', thread: mainThread },
      ...{ wake: 'plugin', boundMs: start },
    })
    .execute()
  await db
    .insertInto('jobApplierAssistantSeen')
    .values({ caller: 'claude', seenMs: start })
    .execute()
  await db
    .insertInto('jobApplierActionTimes')
    .values(
      ['assistantFix', 'outreachDraft', 'answers', 'mail'].map((kind, i) => ({
        itemKey: `${kind}:synthetic-${i}`,
        kind,
        jobId: i % 2 ? jobIds.applied : null,
        firstSeenMs: start + i * minute,
        actedMs: i % 2 ? start + (i + 5) * minute : null,
      })),
    )
    .execute()
  await saveJobSearch(db, { roles: ['Head of Product', 'Product Lead'] })
  await db.insertInto('jobApplierOnboarding').values({ id: 1, completedMs: start }).execute()
  // The last check found nothing newer.
  await db.insertInto('jobApplierUpdate').values({ id: 1, checkedMs: start }).execute()
}
