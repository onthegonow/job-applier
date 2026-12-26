// The workflow in a process of its own that the test kills while it waits for an answer.
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { sql } from 'kysely'
import { recordEdit, recordSuggestions } from '../../src/learning/learning-store.js'
import { evidenceFor } from '../../src/learning/suggest-rules.js'
import { taskQueue } from '../../src/providers/task-queue.js'
import { database } from '../providers/assistant-server.test.js'
import { logger, setup } from './fixture.test.js'
import { host } from './rules-host.test.js'

void test(
  'a killed app keeps the question, asks it once and stores the rules once',
  { timeout: 90_000 },
  async (t) => {
    const { paths, change } = await setup(t)
    const file = join(paths.root, 'app.db')
    const db = await database(file)
    await sql`PRAGMA busy_timeout = 5000`.execute(db)
    for (const id of ['1', '2', '3', '4', '5']) {
      const context = { id, region: 'US', title: 'Product Manager', document: 'resume' } as never
      const proposal = { changes: [change('t5', 'Proposed')], eligible: true }
      await recordSuggestions({ kysely: db, logger }, context, proposal, 'run-' + id, paths)
      const decision = { field: 't5', run: 'run-' + id, reopen: false, action: 'accept' } as never
      const changes = { t5: ['Before', 'Proposed'] as [string, string] }
      const edit = { jobId: id, region: 'us' as const, atMs: 1, changes, decisions: [decision] }
      await recordEdit(db, edit, paths)
    }
    const waiting = () =>
      db
        .selectFrom('workflowStep')
        .select('status')
        .where('status', '=', 'scheduled')
        .executeTakeFirst()
    const first = await host(file, true)
    while (!(await waiting())) await sleep(20)
    await first()

    const second = await host(file, false)
    t.after(async () => {
      await second()
      await db.destroy()
    })
    const queue = taskQueue(db)
    const [{ taskId }] = await queue.waiting()
    const claim = await queue.claim(taskId, 'worker')
    const { items } = await evidenceFor(db, 'us')
    const answer = {
      rules: [
        {
          text: 'Open bullets with the outcome.',
          kind: 'style',
          section: 'bullet',
          titleGroup: null,
          evidence: items.map((item) => item.eventId),
        },
      ],
    }
    const sent = await queue.submit(taskId, claim!.claimToken, JSON.stringify(answer))
    assert.equal(sent.result, 'accepted')
    const run = () => db.selectFrom('workflowRuns').selectAll().executeTakeFirstOrThrow()
    while ((await run()).status === 'running') await sleep(100)
    assert.equal((await run()).status, 'completed')
    const learned = await db
      .selectFrom('jobApplierLearningRules')
      .select(['resume', 'status'])
      .where('origin', '=', 'learned')
      .execute()
    assert.deepEqual(learned, [{ resume: 'us', status: 'suggested' }])
    const tasks = await db.selectFrom('jobApplierAssistantTasks').selectAll().execute()
    assert.deepEqual(
      tasks.map((task) => [task.claims, task.prompt, task.answer]),
      [[1, null, null]],
    )
  },
)
