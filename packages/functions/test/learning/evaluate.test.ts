import assert from 'node:assert/strict'
import { test } from 'node:test'
import { countOutcomes } from '../../src/learning/evaluate.js'
import { setup } from './fixture.test.js'

type Outcome = 'kept' | 'reworded' | 'reverted' | 'pending'

void test('outcomes are counted with and without learned rules, for each résumé on its own', async (t) => {
  const { db } = await setup(t)
  const add = async (
    runId: string,
    learnedRules: number,
    ended: Outcome[],
    extra: { resume?: 'eu'; recovered?: 1; jobId?: string } = {},
  ) => {
    const run = { jobId: runId, resume: 'us' as const, titleGroup: 'Nurse', createdMs: 1, ...extra }
    await db
      .insertInto('jobApplierLearningRuns')
      .values({ ...run, runId, learnedRules })
      .execute()
    for (const [i, outcome] of ended.entries()) {
      const suggestionId = runId + i
      const text = { section: 'bullet' as const, proposedText: 'x', reason: '' }
      await db
        .insertInto('jobApplierLearningSuggestions')
        .values({ suggestionId, runId, field: 't' + i, requirementIdsJson: '[]', ...text })
        .execute()
      await end(suggestionId, 'completed', outcome)
    }
  }
  const end = (suggestionId: string, stage: 'completed' | 'submitted', outcome: Outcome) =>
    db
      .insertInto('jobApplierLearningOutcomes')
      .values({ suggestionId, stage, outcome, finalText: '', atMs: 1 })
      .execute()

  assert.deepEqual(await countOutcomes(db), [])
  await add('a', 2, ['kept', 'kept', 'reworded'])
  await add('b', 1, ['kept', 'pending'])
  await add('c', 0, ['reverted', 'kept'])
  await add('c2', 0, ['reverted'], { jobId: 'c' })
  await add('old', 0, ['kept'], { recovered: 1 })
  await add('e', 1, ['reverted'], { resume: 'eu' })
  // Submitted later: only what was there at the submission counts.
  await end('a0', 'submitted', 'reworded')
  await end('a1', 'submitted', 'kept')

  const zero = { kept: 0, reworded: 0, reverted: 0, pending: 0 }
  const byKey = (await countOutcomes(db)).sort((x, y) =>
    (x.resume + x.learned).localeCompare(y.resume + y.learned),
  )
  assert.deepEqual(byKey, [
    { ...zero, resume: 'eu', learned: true, jobs: 1, reverted: 1 },
    { ...zero, resume: 'us', learned: false, jobs: 1, kept: 1, reverted: 2 },
    { ...zero, resume: 'us', learned: true, jobs: 2, kept: 2, reworded: 1, pending: 1 },
  ])
})
