// What the picked examples of a study teach. Every person, employer and text is invented.
import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { InMemoryWorkflowService } from '@pikku/core/services/in-memory-workflow'
import { pikkuServices } from '#pikku/setup'
import '../../.pikku/pikku-bootstrap.gen.js'
import {
  openPeerPicks,
  savePeerLearning,
  startPeerLearningTask,
} from '../../src/functions/app/peer-learning.function.js'
import { settlePeerLearning } from '../../src/functions/app/peer-study.function.js'
import {
  checkUsageLimit,
  clearTextTask,
  watchTextTask,
} from '../../src/functions/assistant/text-task.function.js'
import { pickTextProvider } from '../../src/functions/providers/provider.function.js'
import { placeRecommendations } from '../../src/job-applier/peer-learning.js'
import { isAnswered, PlacePeerSuggestionsInput } from '../../src/job-applier/peer-study.schemas.js'
import {
  decideSuggestion,
  deleteStudy,
  openStudy,
  picksMark,
  readStudy,
  saveFound,
  saveOwnProfile,
  saveRead,
  setLearnState,
  voteProfile,
} from '../../src/job-applier/peer-study.js'
import { preferencesFor } from '../../src/learning/preferences.js'
import { listRules, switchRule } from '../../src/learning/rules.js'
import { setProviderForTests } from '../../src/providers/registry.js'
import { ownFound, peerRead, peersFound } from '../lib/fixtures/areas/peers.js'
import { fields, logger, setup, titles } from '../learning/fixture.test.js'
import { fakeProvider, type FakeReply } from '../providers/fake-provider.js'

const steps = {
  openPeerPicks,
  pickTextProvider,
  startPeerLearningTask,
  watchTextTask,
  checkUsageLimit,
  savePeerLearning,
  clearTextTask,
  settlePeerLearning,
}
const about = 'I turn a noisy ward into a calm one, every single shift.'
const people = peersFound.slice(0, 4).map((found) => ({ ...peerRead(found), about }))
const own = { ...peerRead(ownFound), headline: 'Nurse since 2015', about: '' }

async function learning(t: TestContext, script: FakeReply[]) {
  const kit = await setup(t)
  const { db } = kit
  const studyId = await openStudy(db, { role: 'Ward Lead', industries: [], origin: 'page' })
  await saveFound(db, studyId, people)
  await saveRead(db, studyId, people)
  await saveOwnProfile(db, studyId, own)
  for (const { url } of people.slice(0, 3)) await voteProfile(db, { studyId, url, vote: 1 })
  await voteProfile(db, { studyId, url: people[3].url, vote: -1, note: 'Too vague' })
  // Skips the pauses between attempts.
  t.mock.method(globalThis, 'setTimeout', (run: () => void) => setImmediate(run))
  const provider = fakeProvider(script)
  setProviderForTests(provider)
  t.after(() => setProviderForTests(null))
  const workflows = new InMemoryWorkflowService()
  const services = { logger, kysely: db, workflowService: workflows } as never
  await pikkuServices(async () => ({}))({} as never, services)
  const rpc = {
    rpcWithWire: (name: keyof typeof steps, data: never, wire: never) =>
      steps[name].func({ kysely: db, logger } as never, data, wire),
  }
  const run = async (runId: string) => {
    // The last vote was long ago. `peer-capture.test.ts` has a comparison that waits for votes.
    await db.updateTable('jobApplierPeerStudies').set({ votedMs: 0 }).execute()
    const wire = { type: 'internal' } as const
    const options = { inline: true, runId }
    await workflows.startWorkflow('learnFromPeers', { studyId }, wire, rpc as never, options)
    return (await workflows.getRun(runId))?.output
  }
  const rules = async () => (await listRules(db)).rules.filter(({ origin }) => origin === 'peers')
  return { ...kit, studyId, provider, workflows, run, rules }
}
const all = [1, 2, 3]
const advice = (text: string, extra: object = {}) => ({
  section: 'headline',
  text,
  source: 'research',
  current: null,
  options: [] as object[],
  recommended: 0,
  examples: all,
  ...extra,
})
const preference = (text: string, examples = all) => ({
  kind: 'style',
  section: 'bullet',
  text,
  examples,
})
const say = (...texts: string[]) => ({ options: texts.map((text) => ({ kind: 'wording', text })) })
const answer = (linkedin: object[], resume: object[]) => ({
  answer: JSON.stringify({ linkedin, resume }),
})
const scale = 'Lead bullets with the scale of the product or team.'

void test('picks give suggestions and a rule that is off until the person switches it on', async (t) => {
  const { db, studyId, provider, workflows, run, rules } = await learning(t, [
    answer(
      [
        advice('Name your employer in the headline.', { examples: [1, 2, 2, 3, 9] }),
        advice('Say since when.', {
          ...say('Nurse, since 2015', 'Nurse since 2015', 'A nurse since 2015'),
          ...{ current: 'Nurse since 2015', recommended: 2, examples: [1, 2] },
        }),
        advice('Give a number.', { section: 'about', ...say('Nurse with 40 staff') }),
        advice('Name a clinic.', { section: 'about', ...say('Nurse at Zorblatt Clinic') }),
        advice('Only one shows this.', { examples: [1] }),
        advice('Say it as your résumé does.', { source: 'both', examples: [1] }),
        advice('LinkedIn says “since 2015”. Which is right?', {
          ...{ source: 'resume', recommended: null, examples: [] },
          options: [
            { kind: 'linkedin', text: 'since 2015' },
            { kind: 'resume', text: fields.t5 },
          ],
        }),
        advice('One says 1987 and the other does not.', {
          ...{ source: 'resume', examples: [] },
          options: [{ kind: 'linkedin', text: 'since 1987' }],
        }),
      ],
      [preference(scale), preference('Put zorblatt work first.'), preference('Trim it.', [1, 2])],
    ),
  ])
  assert.deepEqual(await run('one'), { outcome: 'done' })
  const { study, suggestions } = await readStudy(db, studyId)
  assert.deepEqual([study.learnState, study.refusedRules], ['done', 1])
  const shown = Object.fromEntries(
    suggestions.map((each) => [
      each.text,
      each.target === 'linkedin'
        ? [
            ...[each.source, each.support, each.recommended, each.choice],
            each.options.map(({ kind, text }) => text || kind),
          ]
        : [each.support],
    ]),
  )
  assert.deepEqual(shown, {
    'Name your employer in the headline.': ['research', 3, null, null, ['keep']],
    'Say since when.': [
      ...['research', 2, 1, null],
      ['Nurse, since 2015', 'A nurse since 2015', 'keep'],
    ],
    'Give a number.': ['research', 3, null, null, ['keep']],
    'Name a clinic.': ['research', 3, null, null, ['keep']],
    'Say it as your résumé does.': ['resume', 0, null, null, ['keep']],
    'LinkedIn says “since 2015”. Which is right?': [
      ...['resume', 0, null, null],
      ['since 2015', fields.t5],
    ],
    [scale]: [3],
  })
  const [rule, ...others] = await rules()
  assert.equal(others.length, 0)
  assert.deepEqual([rule.text, rule.status, rule.resume], [scale, 'suggested', null])
  assert.equal(suggestions.find(({ target }) => target === 'resume')!.ruleId, rule.ruleId)

  const block = (runId: string) =>
    preferencesFor(
      { kysely: db, logger },
      { id: '1', region: 'US', title: titles[1], document: 'resume' } as never,
      runId,
    )
  assert.equal(await block('before'), '')
  assert.equal(await switchRule(db, { ruleId: rule.ruleId, on: true }), null)
  const after = await block('after')
  assert.match(after, /Lead bullets with the scale/)
  assert.doesNotMatch(after, /noisy ward|Zorblatt|Alba/)

  const [{ prompt, taskId }] = provider.calls
  assert.match(prompt, /noisy ward/)
  assert.ok(prompt.includes(fields.t5), 'the main résumé is there to compare')
  assert.match(prompt, /"featured":true/)
  assert.doesNotMatch(prompt, /Alba|linkedin\.com/)
  assert.equal((await provider.check(taskId)).state, 'failed', 'its text is cleared')
  const history = JSON.stringify([
    await workflows.getRun('one'),
    await workflows.getRunHistory('one'),
  ])
  assert.doesNotMatch(history, /noisy ward|Zorblatt|Alba|Lead bullets/)
})

void test('a replay writes nothing twice, and a new run replaces only what is undecided', async (t) => {
  const copied = 'Say you turn a noisy ward into a calm one.'
  const kit = await learning(t, [
    answer([advice('Name your employer.'), advice('Add skills.')], [preference(scale)]),
    answer(
      [advice('Name your employer.'), advice('State the team.'), advice(copied)],
      [preference('Open with the outcome.')],
    ),
  ])
  const { db, studyId, provider, run, rules } = kit
  t.mock.method(provider, 'clear', async () => {})
  await run('one')
  const before = [await readStudy(db, studyId), await rules()] as const
  const task = { taskId: provider.calls[0].taskId, provider: 'fake' }
  const wire = { workflowStep: { runId: 'one', invocationId: 'x' } } as never
  const mark = await picksMark(db, studyId)
  await savePeerLearning.func({ kysely: db } as never, { studyId, picks: 3, mark, task }, wire)
  assert.deepEqual((await readStudy(db, studyId)).suggestions, before[0].suggestions)
  assert.deepEqual(await rules(), before[1])

  const employer = before[0].suggestions.find(({ text }) => text === 'Name your employer.')!
  await decideSuggestion(db, { id: employer.id, choice: 0 })
  // The same picks are not compared again, unless the person asks for it.
  assert.deepEqual(await run('same'), { outcome: 'done' })
  assert.equal(provider.calls.length, 1)
  await setLearnState(db, studyId, 'running', { learnedMark: null })
  await run('two')
  const { suggestions } = await readStudy(db, studyId)
  assert.deepEqual(suggestions.map(({ text, state }) => `${text} ${state}`).sort(), [
    'Name your employer. suggested',
    'Open with the outcome. suggested',
    'State the team. suggested',
  ])
  assert.deepEqual(
    (await rules()).map(({ text }) => text),
    ['Open with the outcome.'],
  )
})

void test('the main chat puts items on a study once, under the same checks', async (t) => {
  const { db, studyId, run } = await learning(t, [answer([advice('Add skills.')], [])])
  const place = async (...items: object[]) => {
    const input = PlacePeerSuggestionsInput.parse({ studyId, items })
    return (await placeRecommendations({ kysely: db } as never, input)).items
  }
  const item = (text: string, extra: object = {}) => {
    const { examples: _examples, ...rest } = advice(text, extra)
    return { support: 0, ...rest, source: 'profile', ...extra }
  }
  const divided = item('Divide it.', {
    current: 'Nurse since 2015',
    ...say('Nurse | since 2015', 'NURSE since 2015'),
  })
  const lines = 'Nurse\nsince 2015'
  const good = item('Set it out in two lines.', say(lines, 'Nurse, 2015'))
  const [added, ...refused] = await place(
    good,
    item('Give a number.', say('Nurse with 40 staff')),
    item('Name a clinic.', say('Nurse at Zorblatt Clinic')),
    item('Too few.', { source: 'research', support: 1, recommended: null }),
    item('Too many.', { source: 'research', support: 9, recommended: null }),
    item('Quote it.', { current: 'Never written', recommended: null }),
    item('Point at one.', { recommended: 2 }),
    item('Say it again.', { current: 'Nurse since 2015', ...say(' Nurse since 2015 ') }),
    item('Replace it.', { replaces: 'nobody', recommended: null }),
  )
  assert.equal(added.outcome, 'added')
  assert.ok(refused.every(({ outcome, id }) => outcome === 'refused' && id === null))
  const reasons = [
    /“40”/,
    /“Zorblatt/,
    /two examples/,
    /Only 3/,
    /current/,
    /no option/,
    /says already/,
  ]
  for (const [i, reason] of [...reasons, /replaces/].entries())
    assert.match(refused[i].reason!, reason)
  const [{ outcome, id: dividedId }] = await place(divided)
  assert.equal(outcome, 'added', 'a divider or a capital can be the whole change')
  await db.deleteFrom('jobApplierPeerSuggestions').where('id', '=', dividedId!).execute()
  assert.deepEqual(await place(good), [{ outcome: 'unchanged', id: added.id, reason: null }])

  const placed = async () =>
    (await readStudy(db, studyId)).suggestions.flatMap((each) =>
      each.target === 'linkedin' ? [each] : [],
    )
  const [first, ...rest] = await placed()
  assert.equal(rest.length, 0)
  assert.deepEqual([first.options[0].text, first.options.length], [lines, 3])
  assert.equal(isAnswered(first), false, 'a recommended option is no answer')

  // A comparison leaves it there, and it can replace what a comparison found.
  await run('one')
  const found = (await placed()).find(({ text }) => text === 'Add skills.')!
  const better = item('Name your skills.', { replaces: found.id, recommended: null })
  assert.equal((await place(better))[0].outcome, 'replaced')
  assert.equal((await place(better))[0].outcome, 'unchanged')
  assert.deepEqual((await placed()).map(({ text }) => text).sort(), [
    'Name your skills.',
    'Set it out in two lines.',
  ])

  // The person's answer stays, whatever is put there afterwards.
  await assert.rejects(decideSuggestion(db, { id: first.id, choice: 3 }), /no such option/)
  await decideSuggestion(db, { id: first.id, choice: 0 })
  const [changed, instead] = await place(
    { ...good, recommended: 1 },
    item('Something else.', { replaces: first.id, recommended: null }),
  )
  assert.deepEqual([changed.outcome, instead.outcome], ['refused', 'refused'])
  const answered = (await placed()).find(({ id }) => id === first.id)!
  assert.deepEqual([answered.choice, answered.recommended], [0, 0])
  await decideSuggestion(db, { id: first.id, done: true })
  const other = await decideSuggestion(db, { id: first.id, choice: 1 })
  assert.equal(other.state, 'suggested', 'another answer is not on LinkedIn yet')
})

void test('a failure is kept as a code, and a deleted study ends quietly', async (t) => {
  const { db, studyId, provider, run } = await learning(t, [
    { error: { code: 'signed_out', message: 'Synthetic.', effects: 'none' } },
  ])
  assert.deepEqual(await run('one'), { outcome: 'failed' })
  const ended = async () => {
    const { learnState, problem } = (await readStudy(db, studyId)).study
    return [learnState, problem]
  }
  assert.deepEqual(await ended(), ['failed', 'signed_out'])
  await voteProfile(db, { studyId, url: people[0].url, vote: 0 })
  assert.deepEqual(await run('two'), { outcome: 'failed' })
  assert.deepEqual(await ended(), ['failed', 'too_few_picks'])
  await deleteStudy(db, studyId)
  assert.deepEqual(await run('three'), { outcome: 'deleted' })
  assert.equal(provider.calls.length, 1)
})
