import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { preferencesFor } from '../../src/learning/preferences.js'
import {
  confirmRule,
  forgetRule,
  listRules,
  ruleLimit,
  runRules,
  saveRule,
  setLearning,
  switchRule,
} from '../../src/learning/rules.js'
import type { Rule } from '../../src/learning/learning.schemas.js'
import type { z } from 'zod'
import { logger, setup, titles } from './fixture.test.js'

type Fields = Partial<z.infer<typeof Rule>> & { createdMs?: number }
async function kit(t: TestContext) {
  const base = await setup(t)
  const { db } = base
  let next = 0
  const add = async ({ resume = 'us', contested: _, ...rule }: Fields = {}) => {
    const ruleId = rule.ruleId ?? 'rule-' + ++next
    await db
      .insertInto('jobApplierLearningRules')
      .values({
        ruleId,
        resume,
        pattern: resume ? 0 : 1,
        text: `Synthetic preference ${ruleId}.`,
        kind: 'style',
        section: 'bullet',
        status: 'on',
        origin: 'typed',
        createdMs: ++next,
        ...rule,
      })
      .execute()
    return ruleId
  }
  const block = (run: string, id = '1', region: 'US' | 'EU' = 'US', document = 'resume') =>
    preferencesFor(
      { kysely: db, logger },
      { id, region, title: titles[id], document } as never,
      run,
    )
  return { ...base, add, block }
}
const labels = (block: string) => [...block.matchAll(/^R\d+ .*?: (.*)$/gm)].map((m) => m[1])

void test('nothing is switched on to begin with, so nothing reaches the prompt', async (t) => {
  const { db, block } = await kit(t)
  assert.equal(await block('run'), '')
  const { rules, enabled } = await listRules(db)
  assert.equal(enabled, true)
  assert.equal(rules.length, 12)
  assert.ok(rules.every((rule) => rule.status === 'suggested' && rule.origin === 'starter'))
})

void test('only rules for this résumé and title group appear, strongest first', async (t) => {
  const { add, block } = await kit(t)
  await add({ ruleId: 'pattern', resume: null, origin: 'learned' })
  await add({ ruleId: 'typed-pattern', resume: null })
  await add({ ruleId: 'learned', origin: 'learned' })
  await add({ ruleId: 'typed-old' })
  await add({ ruleId: 'typed-new' })
  await add({ ruleId: 'off', status: 'off' })
  await add({ ruleId: 'suggested', status: 'suggested' })
  await add({ ruleId: 'other-group', titleGroup: 'Nurse Educator' })
  await add({ ruleId: 'eu-only', resume: 'eu' })
  const order = (names: string[]) => names.map((name) => `Synthetic preference ${name}.`)
  assert.deepEqual(
    labels(await block('us')),
    order(['typed-new', 'typed-old', 'learned', 'typed-pattern', 'pattern']),
  )
  const europe = labels(await block('eu', '1', 'EU'))
  assert.deepEqual(europe, order(['eu-only', 'typed-pattern', 'pattern']))
  assert.equal(labels(await block('head', '4')).at(0), 'Synthetic preference other-group.')
  assert.equal(await block('letter', '1', 'US', 'letter'), '')
})

void test('the reviewer sees the writer’s rules, less any switched off in between', async (t) => {
  const { db, add, block, suggest, change } = await kit(t)
  await add({ ruleId: 'one' })
  await add({ ruleId: 'two' })
  const written = await block('run')
  await add({ ruleId: 'late' })
  assert.equal(await block('run'), written)
  await switchRule(db, { ruleId: 'two', on: false })
  // Labels keep their meaning, so R2 is still rule one.
  assert.match(await block('run'), /^R2 \(bullet, style\): Synthetic preference one\.$/m)
  assert.doesNotMatch(await block('run'), /^R1 /m)
  await suggest('run', '1', [change('t5', 'New', { rules: ['R2', 'R9', 'one'] })])
  assert.deepEqual((await runRules(db, 'run')).fields, { t5: ['Synthetic preference one.'] })
  await setLearning(db, false)
  assert.equal(await block('run'), '')
  assert.equal(await block('another'), '')
})

void test('every fifth new job is written without learned rules', async (t) => {
  const { db, add, block } = await kit(t)
  await add({ ruleId: 'learned', origin: 'learned' })
  await add({ ruleId: 'typed' })
  for (const id of ['1', '2', '3', '4', '5', '6']) await block('run-' + id, id)
  await block('run-1-again', '1')
  await block('run-5-again', '5')
  const runs = await db
    .selectFrom('jobApplierLearningRuns')
    .select(['runId', 'baseline', 'learnedRules'])
    .orderBy('runId')
    .execute()
  assert.deepEqual(
    runs.map((r) => [r.runId, r.baseline, r.learnedRules]),
    [
      ['run-1', 0, 1],
      ['run-1-again', 0, 1],
      ['run-2', 0, 1],
      ['run-3', 0, 1],
      ['run-4', 0, 1],
      ['run-5', 1, 0],
      ['run-5-again', 1, 0],
      ['run-6', 0, 1],
    ],
  )
  assert.equal((await runRules(db, 'run-5')).baseline, true)
})

void test('a résumé is still written when its rules cannot be read', async (t) => {
  const { db, block } = await kit(t)
  await db.schema.dropTable('jobApplierLearningRules').execute()
  assert.equal(await block('run'), '')
})

void test('a typed rule starts off, and a learned one keeps its strict check when edited', async (t) => {
  const { db, add } = await kit(t)
  const typed = {
    resume: 'us' as const,
    kind: 'style' as const,
    section: 'any' as const,
    titleGroup: null,
    text: 'Stay under 20 words.',
  }
  assert.equal(await saveRule(db, typed), null)
  const saved = (await listRules(db)).rules.find((rule) => rule.origin === 'typed')!
  assert.deepEqual([saved.status, saved.text], ['off', typed.text])
  const ruleId = await add({ origin: 'learned', status: 'suggested', text: 'Keep it short.' })
  assert.equal(await saveRule(db, { ...typed, ruleId }), 'number')
  assert.equal(await saveRule(db, { ...typed, ruleId, text: 'Praise zorblatt often.' }), 'employer')
  // An edit cannot move a rule to another résumé.
  assert.equal(await saveRule(db, { ...typed, ruleId, resume: 'eu', text: 'Keep it brief.' }), null)
  const edited = (await listRules(db)).rules.find((rule) => rule.ruleId === ruleId)!
  assert.deepEqual(
    [edited.resume, edited.text, edited.status],
    ['us', 'Keep it brief.', 'suggested'],
  )
  assert.equal(await saveRule(db, { ...typed, ruleId: 'gone' }), 'missing')
})

void test('a rule that became unsafe cannot be switched on, nor can a thirteenth', async (t) => {
  const { db, add } = await kit(t)
  const unsafe = await add({ origin: 'learned', status: 'off', text: 'Praise zorblatt often.' })
  assert.equal(await switchRule(db, { ruleId: unsafe, on: true }), 'employer')
  for (let i = 0; i < ruleLimit; i++) await add()
  const extra = await add({ status: 'off' })
  assert.equal(await switchRule(db, { ruleId: extra, on: true }), 'full')
  const europe = await add({ status: 'off', resume: 'eu' })
  assert.equal(await switchRule(db, { ruleId: europe, on: true }), null)
})

void test('two decisions against a rule switch it off and ask, whatever else is on', async (t) => {
  const { db, add, block, change, suggest, save } = await kit(t)
  const ruleId = await add({ text: 'Open with the outcome.' })
  const other = await add({ text: 'Keep it short.' })
  const state = async () =>
    (await listRules(db)).rules.filter((r) => [ruleId, other].includes(r.ruleId))
  await block('run')
  // The newest typed rule comes first, so R2 is the one under test.
  await suggest('run', '1', [
    change('t2', 'A', { rules: ['R2'] }),
    change('t3', 'B', { rules: ['R2'] }),
    change('t5', 'C', { rules: ['R2'] }),
    change('t6', 'D', { rules: ['R1'] }),
  ])
  const reject = (field: string, extra = {}) =>
    save('1', { [field]: 'same' }, 'run', [{ field, action: 'reject', ...extra }])
  await reject('t2', { reason: 'untrue' })
  await reject('t3')
  await reject('t6')
  assert.ok((await state()).every((rule) => rule.status === 'on'))
  await reject('t5', { batch: 3 })
  assert.ok(
    (await state()).every((rule) => rule.status === 'on'),
    'a bulk click is half',
  )
  await save('1', { t2: 'same' }, 'run', [{ field: 't2', reopen: true }])
  await reject('t2', { reason: 'wording' })
  assert.deepEqual(
    (await state()).map((r) => [r.ruleId, r.status, r.contested]).sort(),
    [
      [other, 'on', false],
      [ruleId, 'off', true],
    ].sort(),
  )
  // The person can switch it back on, and old decisions no longer count against it.
  await new Promise((resolve) => setTimeout(resolve, 2))
  assert.equal(await switchRule(db, { ruleId, on: true }), null)
  await reject('t3')
  const again = (await state()).find((r) => r.ruleId === ruleId)!
  assert.deepEqual([again.status, again.contested], ['on', false])
})

void test('the list shows what a rule rests on, its accept rate and when it is stale', async (t) => {
  const { db, add, block, change, suggest, save, events } = await kit(t)
  const ruleId = await add()
  await switchRule(db, { ruleId, on: false })
  await switchRule(db, { ruleId, on: true })
  await block('run')
  await suggest('run', '1', [
    change('t2', 'A', { rules: ['R1'] }),
    change('t3', 'B', { rules: ['R1'] }),
  ])
  await save('1', { t2: 'A' }, 'run', [{ field: 't2', action: 'accept' }])
  const [event] = await events()
  await db
    .insertInto('jobApplierLearningSupport')
    .values({ ruleId, eventId: event.eventId })
    .execute()
  const view = async (now?: number) =>
    (await listRules(db, undefined, now)).rules.find((rule) => rule.ruleId === ruleId)!
  const fresh = await view()
  assert.deepEqual([fresh.accepted, fresh.decided, fresh.stale], [1, 1, false])
  assert.deepEqual(fresh.support, [{ jobId: '1', decisions: 1 }])
  assert.ok(fresh.lastUsedMs)
  const later = Date.now() + 91 * 86_400_000
  assert.equal((await view(later)).stale, true)
  await forgetRule(db, ruleId)
  assert.equal(await view(), undefined)
  assert.deepEqual(await db.selectFrom('jobApplierLearningSupport').selectAll().execute(), [])
  assert.equal((await events()).length, 1)
  assert.equal(await confirmRule(db, ruleId), 'missing')
})
