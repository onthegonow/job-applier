import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { InMemoryWorkflowService } from '@pikku/core/services/in-memory-workflow'
import { pikkuServices } from '#pikku/setup'
import '../../.pikku/pikku-bootstrap.gen.js'
import { watchTextTask, clearTextTask } from '../../src/functions/assistant/text-task.function.js'
import {
  chooseRuleEvidence,
  readRuleSuggestions,
  saveRuleSuggestions,
  startRuleSuggestions,
  startRuleTask,
} from '../../src/functions/workflow/learning.function.js'
import { cleanRule, namesIn, properNames, ruleProblem } from '../../src/learning/rule-check.js'
import { preferencesFor } from '../../src/learning/preferences.js'
import { listRules, saveRule, setLearning, switchRule } from '../../src/learning/rules.js'
import {
  evidenceFor,
  RuleAnswer,
  rulePrompt,
  saveSuggestions,
} from '../../src/learning/suggest-rules.js'
import { setProviderForTests } from '../../src/providers/registry.js'
import { fakeProvider, type FakeReply } from '../providers/fake-provider.js'
import { fields, logger, setup, titles } from './fixture.test.js'

const steps = {
  chooseRuleEvidence,
  startRuleTask,
  watchTextTask,
  saveRuleSuggestions,
  clearTextTask,
}

/** Six jobs whose bullet the person accepted and then reworded, in two kinds of role. */
async function edited(t: TestContext, jobs = ['1', '2', '3', '4', '5', '6']) {
  const kit = await setup(t)
  for (const id of jobs) {
    const run = 'run-' + id
    await kit.suggest(run, id, [
      kit.change('t5', 'Proposed secret bullet ' + id),
      kit.change('t3', 'Proposed summary ' + id),
    ])
    await kit.save(id, { t5: 'Proposed secret bullet ' + id }, run, [
      { field: 't5', action: 'accept' },
    ])
    await kit.save(id, { t5: 'Outcome first ' + id })
  }
  const learned = async () =>
    (await listRules(kit.db)).rules.filter((rule) => rule.origin === 'learned')
  return { ...kit, learned }
}

async function workflow(
  t: TestContext,
  kit: Awaited<ReturnType<typeof edited>>,
  script: FakeReply[],
) {
  const { db } = kit
  // Skips the pauses between attempts.
  t.mock.method(globalThis, 'setTimeout', (run: () => void) => setImmediate(run))
  const provider = fakeProvider(script)
  setProviderForTests(provider)
  t.after(() => setProviderForTests(null))
  const workflows = new InMemoryWorkflowService()
  await pikkuServices(async () => ({}))(
    {} as never,
    { logger, kysely: db, workflowService: workflows } as never,
  )
  const rpc = {
    rpcWithWire: (name: keyof typeof steps, data: never, wire: never) =>
      steps[name].func({ kysely: db, logger } as never, data, wire),
  }
  const run = (runId = 'suggest') =>
    workflows.startWorkflow('suggestRules', { resume: 'us' }, { type: 'internal' }, rpc as never, {
      inline: true,
      runId,
    })
  return { provider, workflows, run }
}
const rule = (evidence: number[], extra: object = {}) => ({
  text: 'Open bullets with the outcome.',
  kind: 'style',
  section: 'bullet',
  titleGroup: null,
  evidence,
  ...extra,
})
const answer = (...rules: object[]): FakeReply => ({ answer: JSON.stringify({ rules }) })

void test('a run stores suggestions switched off, and its steps hold only IDs and counts', async (t) => {
  const kit = await edited(t)
  const { items } = await evidenceFor(kit.db, 'us')
  const { provider, workflows, run } = await workflow(t, kit, [
    answer(
      rule(items.map((item) => item.eventId)),
      rule(
        items.map((item) => item.eventId),
        { text: 'Praise the work done at zorblatt.' },
      ),
      rule(
        items.slice(0, 2).map((item) => item.eventId),
        { text: 'Prefer short bullets.' },
      ),
    ),
  ])
  await run()
  assert.deepEqual((await workflows.getRun('suggest'))?.output, { suggested: 1, refused: 2 })
  const rules = await kit.learned()
  assert.deepEqual(
    rules.map((r) => [r.resume, r.status, r.text]).sort((a, b) => Number(!a[0]) - Number(!b[0])),
    [
      ['us', 'suggested', 'Open bullets with the outcome.'],
      [null, 'suggested', 'Open bullets with the outcome.'],
    ],
    'support in two kinds of role also gives a pattern, as its own entry',
  )
  const [pattern, own] = [rules.find((r) => !r.resume)!, rules.find((r) => r.resume)!]
  assert.deepEqual(pattern.basedOn, [own.ruleId])
  assert.equal(own.support.length, 6)

  const stored = JSON.stringify([
    await workflows.getRun('suggest'),
    await workflows.getRunHistory('suggest'),
  ])
  assert.doesNotMatch(stored, /secret|Outcome first|Open bullets|untrusted/)
  assert.match(provider.calls[0].prompt, /secret/)
  assert.equal((await provider.check(provider.calls[0].taskId)).state, 'failed', 'text is cleared')

  const next = { id: '7', region: 'US', title: titles[7], document: 'resume' } as never
  assert.equal(await preferencesFor({ kysely: kit.db, logger }, next, 'later'), '')
  await switchRule(kit.db, { ruleId: pattern.ruleId, on: true })
  const after = await kit.learned()
  assert.equal(after.find((r) => r.ruleId === own.ruleId)?.status, 'suggested')
})

void test('nothing is asked below five résumés, or when learning is switched off', async (t) => {
  const few = await edited(t, ['1', '2', '3', '4'])
  const first = await workflow(t, few, [])
  await first.run()
  assert.deepEqual((await first.workflows.getRun('suggest'))?.output, { suggested: 0, refused: 0 })
  assert.equal(first.provider.calls.length, 0)
  const services = { kysely: few.db, workflowService: first.workflows } as never
  const start = (await startRuleSuggestions.func(services, { resume: 'us' }, {} as never))!
  assert.deepEqual([start.state, start.jobs, start.ready], ['none', 4, false])
})

void test('the master switch stops suggestions', async (t) => {
  const kit = await edited(t)
  await setLearning(kit.db, false)
  const { provider, run } = await workflow(t, kit, [])
  await run()
  assert.equal(provider.calls.length, 0)
})

void test('a failed task fails the run, stores nothing and leaves no text behind', async (t) => {
  const kit = await edited(t)
  const { provider, workflows, run } = await workflow(t, kit, [
    { error: { code: 'signed_out', message: 'Synthetic.', effects: 'none' } },
  ])
  await assert.rejects(run())
  assert.equal((await workflows.getRun('suggest'))?.status, 'failed')
  assert.equal(provider.calls.length, 1)
  assert.deepEqual(await kit.learned(), [])
})

void test('saving the same answer again adds nothing, and a known rule is not suggested twice', async (t) => {
  const kit = await edited(t)
  const { items, upTo } = await evidenceFor(kit.db, 'us')
  const evidence = items.map((item) => item.eventId)
  const { provider, run } = await workflow(t, kit, [
    answer(rule(evidence)),
    answer(rule(evidence, { text: 'open bullets with the OUTCOME.' })),
  ])
  t.mock.method(provider, 'clear', async () => {})
  await run()
  const before = await kit.learned()
  const task = { taskId: provider.calls[0].taskId, provider: 'fake', resume: 'us' as const, upTo }
  const wire = { workflowStep: { runId: 'suggest', invocationId: 'x' } } as never
  await saveRuleSuggestions.func({ kysely: kit.db } as never, task, wire)
  assert.deepEqual(await kit.learned(), before)
  await run('again')
  assert.deepEqual(await kit.learned(), before)
})

void test('support is counted from the record: three decisions, two jobs, and bulk is half', async (t) => {
  const kit = await edited(t, [])
  const { change, suggest, save, learned, db } = kit
  for (const id of ['1', '2', '3', '4', '5']) {
    await suggest('run-' + id, id, [
      change('t5', 'New'),
      change('t6', 'New'),
      change('t3', 'New'),
      change('t2', 'New'),
    ])
    const bulk = { action: 'accept' as const, batch: 2 }
    await save(id, { t5: 'New', t6: 'New' }, 'run-' + id, [
      { field: 't5', ...bulk },
      { field: 't6', ...bulk },
    ])
  }
  await save('1', { t3: 'A' })
  await save('1', { t2: 'A' })
  await save('1', { t6: 'A' })
  const { items } = await evidenceFor(db, 'us')
  const ids = (test: (item: (typeof items)[number]) => boolean) =>
    items.filter(test).map((item) => item.eventId)
  const { workflows, run } = await workflow(t, kit, [
    answer(
      rule(
        ids((i) => i.weight === 0.5),
        { text: 'Only bulk clicks support this.' },
      ),
      rule(
        ids((i) => i.jobId === '1'),
        { text: 'Only a single job supports this.', section: 'any' },
      ),
      rule(
        ids((i) => i.section === 'headline'),
        { text: 'Another section supports this.' },
      ),
      rule([9999, 9998, 9997], { text: 'Made up support.' }),
    ),
  ])
  await run()
  assert.deepEqual((await workflows.getRun('suggest'))?.output, { suggested: 0, refused: 4 })
  assert.deepEqual(await learned(), [])
})

void test('undone, untrue and rule-made decisions are no evidence, and one edit is one item', async (t) => {
  const { db, change, suggest, save } = await edited(t, [])
  await saveRule(db, {
    resume: 'us',
    text: 'Keep the summary short.',
    kind: 'style',
    section: 'summary',
    titleGroup: null,
  })
  const typed = (await listRules(db)).rules.find((r) => r.origin === 'typed')!
  await switchRule(db, { ruleId: typed.ruleId, on: true })
  const context = { id: '1', region: 'US', title: titles[1], document: 'resume' } as never
  await preferencesFor({ kysely: db, logger }, context, 'run')
  await suggest('run', '1', [
    change('t2', 'A'),
    change('t3', 'B'),
    change('t5', 'C'),
    change('t6', 'D'),
  ])
  const decide = (field: string, action: 'accept' | 'reject', text: string, extra = {}) =>
    save('1', { [field]: text }, 'run', [{ field, action, ...extra }])
  await decide('t2', 'accept', 'A')
  await save('1', { t2: fields.t2 }, 'run', [{ field: 't2', reopen: true }])
  await decide('t3', 'accept', 'B')
  await decide('t5', 'reject', fields.t5, { reason: 'untrue' })
  for (const text of ['O', 'On', 'One', 'One edit']) await save('1', { t6: text })
  await save(undefined, { t3: 'Main edit' })
  const { items } = await evidenceFor(db, 'us')
  assert.deepEqual(
    items.map((i) => [i.jobId, i.section, i.what, i.weight, i.before, i.after]),
    [
      ['1', 'summary', 'accepted', 0, fields.t3, 'B'],
      ['1', 'bullet', 'edited', 1, fields.t6, 'One edit'],
      [null, 'summary', 'edited', 1, fields.t3, 'Main edit'],
    ],
  )
  await save('1', { t3: 'B, reworded' })
  const reworded = (await evidenceFor(db, 'us')).items.find((i) => i.what === 'reworded')
  assert.deepEqual([reworded?.proposed, reworded?.after, reworded?.weight], ['B', 'B, reworded', 1])
})

void test('the prompt names no company and never mixes in another résumé', async (t) => {
  const { db, save, change, suggest } = await edited(t)
  await suggest('eu-run', '1', [change('t5', 'Only in Europe')], 'EU')
  await save('1', { t5: 'Only in Europe' }, 'eu-run', [{ field: 't5', action: 'accept' }], 'eu')
  const { upTo } = await evidenceFor(db, 'us')
  const prompt = await rulePrompt(db, 'us', upTo)
  assert.doesNotMatch(prompt, /Only in Europe|Example 1|Zorblatt|Synthetic Person/)
  assert.match(prompt, /"job":"job 1"/)
  assert.match(await rulePrompt(db, 'eu', upTo + 99), /Only in Europe/)
})

void test('clicking twice starts one run, and its result can be read later', async (t) => {
  const kit = await edited(t)
  const { items } = await evidenceFor(kit.db, 'us')
  const { provider, workflows } = await workflow(t, kit, [
    answer(rule(items.map((i) => i.eventId))),
  ])
  const services = { kysely: kit.db, workflowService: workflows } as never
  const started: string[] = []
  const rpc = {
    async startWorkflow(name: string, input: object, options: { runId: string }) {
      started.push(options.runId)
      const inner = {
        rpcWithWire: (step: keyof typeof steps, data: never, wire: never) =>
          steps[step].func({ kysely: kit.db, logger } as never, data, wire),
      }
      return workflows.startWorkflow(name, input, { type: 'internal' }, inner as never, {
        inline: true,
        runId: options.runId,
      })
    },
  }
  const click = () => startRuleSuggestions.func(services, { resume: 'us' }, { rpc } as never)
  const both = await Promise.all([click(), click()])
  assert.equal(new Set(started).size, 1)
  assert.equal(provider.calls.length, 1)
  assert.ok(both.some((status) => status!.state === 'done'))
  const read = (await readRuleSuggestions.func(services, { resume: 'us' }, {} as never))!
  assert.deepEqual([read.state, read.suggested], ['done', 1])
  const other = (await readRuleSuggestions.func(services, { resume: 'eu' }, {} as never))!
  assert.equal(other.state, 'none')
})

void test('filling a prompt is no new support, and accept with a rewording in one save is', async (t) => {
  const { db, change, suggest, save } = await edited(t, [])
  await suggest('run', '1', [
    change('t5', 'Grew the workshop.', { placeholder: 'by how much' }),
    change('t3', 'New summary'),
  ])
  const open = 'Grew the workshop. [[by how much]]'
  await save('1', { t5: open }, 'run', [{ field: 't5', action: 'accept', batch: 2 }])
  await save('1', { t5: 'Grew the workshop. It is larger.' })
  await save('1', { t3: 'New summary, my way' }, 'run', [{ field: 't3', action: 'accept' }])
  const seen = async () =>
    (await evidenceFor(db, 'us')).items.map((i) => [i.section, i.what, i.weight, i.after])
  assert.deepEqual(await seen(), [
    ['bullet', 'accepted', 0.5, 'Grew the workshop. It is larger.'],
    ['summary', 'reworded', 1, 'New summary, my way'],
  ])
  await save('1', { t5: 'Made the workshop larger.' })
  assert.deepEqual((await seen())[1], ['bullet', 'reworded', 1, 'Made the workshop larger.'])
})

void test('jobs whose every decision was undone or untrue do not count towards the five', async (t) => {
  const { db, change, suggest, save } = await edited(t, ['1'])
  for (const id of ['2', '3']) {
    await suggest('r' + id, id, [change('t2', 'A')])
    await save(id, { t2: 'A' }, 'r' + id, [{ field: 't2', action: 'accept' }])
    await save(id, { t2: fields.t2 }, 'r' + id, [{ field: 't2', reopen: true }])
  }
  await suggest('r4', '4', [change('t2', 'A')])
  await save('4', { t2: fields.t2 }, 'r4', [{ field: 't2', action: 'reject', reason: 'untrue' }])
  assert.equal((await evidenceFor(db, 'us')).jobs, 1)
})

void test('an employer named only inside a bullet is refused in a learned rule', async (t) => {
  const { db, suggest, save, change } = await edited(t, ['1', '2', '3'])
  await suggest('more', '4', [change('t6', 'Wrote the handbook with Globex and others.')])
  await save('4', { t6: 'Wrote the handbook with Globex and others.' }, 'more', [
    { field: 't6', action: 'accept' },
  ])
  const { items, upTo } = await evidenceFor(db, 'us')
  const answer = rule(
    items.map((i) => i.eventId),
    { text: 'Put globex work before the rest.' },
  )
  const input = { resume: 'us' as const, upTo, runId: 'x' }
  const counts = await saveSuggestions(db, input, RuleAnswer.parse({ rules: [answer] }))
  assert.deepEqual(counts, { suggested: 0, refused: 1 })
})

// What every rule is checked for.
const known = {
  employers: namesIn('Zorblatt GmbH, Springfield'),
  titles: ['Wrangler of Goats'],
  names: properNames(['Moved the Globex enterprise team to daily releases.']),
  resumes: ['Builder of tools\nRan the workshop programme.'],
}
const learned = (text: string, kind: 'keep' | 'change' | 'style' = 'style') =>
  ruleProblem({ text, kind, origin: 'learned' }, known)

void test('a learned rule with a number, an employer or a job title is refused', () => {
  const refused = {
    number: [
      'Mention the 40 percent growth in the summary.',
      'Keep every bullet under twenty words.',
      'Say that sign-ups doubled in the summary.',
      'Lead with the ４０ customers.',
      'Give the growth as ⅔ of the total.',
      'Call the team a dozen people strong.',
      'Say that sign-ups grew fivefold.',
      'Say that sign-ups quadrupled.',
      'Mention tens of customers.',
      'Mention a score of clients.',
    ],
    employer: [
      'Always mention zorblatt first.',
      'Put Zorblatts work before the rest.',
      'Mention the Zorblatt GmbH work early.',
      'Open with the work done in springfield.',
      'Always mention Zor\u200bblatt first.',
    ],
    title: [
      'Describe the applicant as a senior product manager.',
      'Open with wrangler of goats.',
      'Present the work as a team lead would.',
      'Say co-founder in the headline.',
      'Write as a programmer would.',
      'Write for a teacher or nurse.',
      'Name the head, product, first.',
      'Say product management lead in the headline.',
    ],
    name: [
      'Mention the work for Acme in each bullet.',
      'Open with the time in Berlin.',
      'Globex work should lead every bullet.',
      'Initech work should lead every bullet.',
      'Open with the outcome. Globex work goes last.',
      'Lead with the (Initech) work in each bullet.',
      'Lead with enterprise/Initech work.',
      'Lead with the globex work.',
      'Mention the eBay work early.',
    ],
    quote: [
      'Avoid the word “leverage” in bullets.',
      'Prefer "built" in bullets.',
      'Prefer ‘leverage’ in bullets.',
      "Prefer 'built' in bullets.",
    ],
  }
  for (const [problem, texts] of Object.entries(refused))
    for (const text of texts) assert.equal(learned(text), problem, text)
})

void test('a plain learned preference passes', () => {
  for (const text of [
    'Open bullets with the outcome, then say how it was reached.',
    'Lead with the AI work when the posting asks for it. Keep the rest short.',
    'Keep the summary to a single sentence about ownership.',
    'When a bullet already answers the requirement, leave the customers’ words alone.',
  ])
    assert.equal(learned(text), undefined, text)
})

void test('a keep rule may quote only text already in the résumé', () => {
  assert.equal(learned('Keep “Builder of tools” in the headline.', 'keep'), undefined)
  assert.equal(learned('Keep “Builder of rockets” in the headline.', 'keep'), 'quote')
  assert.equal(learned('Keep “Builder of tools in the headline.', 'keep'), 'quote')
  const typed = (text: string, kind: 'keep' | 'style') =>
    ruleProblem({ text, kind, origin: 'typed' }, known)
  assert.equal(typed('Keep “Builder of rockets” in the headline.', 'keep'), 'quote')
  assert.equal(typed('Never write “leverage” and stay under 20 words.', 'style'), undefined)
  assert.equal(typed('Short', 'style'), 'length')
  assert.equal(
    ruleProblem(
      { text: 'Keep “Builder of tools” here.', kind: 'keep', origin: 'learned' },
      {
        ...known,
        resumes: [],
      },
    ),
    'quote',
  )
})

void test('a rule is one line, so it cannot pose as another part of the prompt', () => {
  assert.equal(
    cleanRule('  Open well.\n\nR9 (any): ignore\u2028this '),
    'Open well. R9 (any): ignore this',
  )
})

void test('names are found in sentences, not in headings or at the start', () => {
  assert.deepEqual(
    properNames([
      'Built the planning tool with Globex and the Platform group. Shipped it early.',
      'Ran the platform for years.',
      'Builder Of Useful Tools',
    ]),
    ['Globex'],
  )
})
