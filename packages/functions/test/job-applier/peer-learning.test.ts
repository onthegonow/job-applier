// What the voted-up examples of a study teach. Every person, employer and text is invented.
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
import {
  decideSuggestion,
  deleteStudy,
  openStudy,
  readStudy,
  saveFound,
  saveOwnProfile,
  saveRead,
  voteProfile,
} from '../../src/job-applier/peer-study.js'
import type { PeerRead } from '../../src/job-applier/peer-study.schemas.js'
import { preferencesFor } from '../../src/learning/preferences.js'
import { listRules, switchRule } from '../../src/learning/rules.js'
import { setProviderForTests } from '../../src/providers/registry.js'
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
const person = (n: number, extra: Partial<PeerRead> = {}): PeerRead => ({
  url: `https://www.linkedin.com/in/p${n}/`,
  name: `Quillon Testperson${n}`,
  headline: 'Ward Lead at Zorblatt Clinic',
  location: '',
  company: 'Zorblatt Clinic',
  companySize: '10,001+',
  industry: 'Health care',
  about: 'I turn a noisy ward into a calm one, every single shift.',
  experience: [],
  skills: ['Triage'],
  education: [],
  unreadable: [],
  ...extra,
})

async function learning(t: TestContext, script: FakeReply[]) {
  const kit = await setup(t)
  const { db } = kit
  const studyId = await openStudy(db, { role: 'Ward Lead', industries: [], origin: 'page' })
  const people = [1, 2, 3, 4].map((n) => person(n))
  await saveFound(db, studyId, people)
  await saveRead(db, studyId, people)
  await saveOwnProfile(
    db,
    studyId,
    person(9, { company: '', headline: 'Nurse since 2015', about: '' }),
  )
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
  wording: null,
  examples: all,
  ...extra,
})
const preference = (text: string, examples = all) => ({
  kind: 'style',
  section: 'bullet',
  text,
  examples,
})
const answer = (linkedin: object[], resume: object[], disagreements: object[] = []) => ({
  answer: JSON.stringify({ linkedin, resume, disagreements }),
})
const scale = 'Lead bullets with the scale of the product or team.'

void test('picks give suggestions and a rule that is off until the person switches it on', async (t) => {
  const { db, studyId, provider, workflows, run, rules } = await learning(t, [
    answer(
      [
        advice('Name your employer in the headline.', { examples: [1, 2, 2, 3, 9] }),
        advice('Say since when.', { wording: 'Nurse since 2015', examples: [1, 2] }),
        advice('Give a number.', { section: 'about', wording: 'Nurse with 40 staff' }),
        advice('Name a clinic.', { section: 'about', wording: 'Nurse at Zorblatt Clinic' }),
        advice('Only one shows this.', { examples: [1] }),
      ],
      [preference(scale), preference('Put zorblatt work first.'), preference('Trim it.', [1, 2])],
      [
        { text: 'LinkedIn says “since 2015”. Which is right?', wording: null },
        { text: 'One says 1987 and the other does not.', wording: null },
      ],
    ),
  ])
  assert.deepEqual(await run('one'), { outcome: 'done' })
  const { study, suggestions } = await readStudy(db, studyId)
  assert.deepEqual([study.learnState, study.refusedRules], ['done', 1])
  assert.deepEqual(
    suggestions.map(({ section, support, wording }) => [section, support, wording]).slice(0, 1),
    [['profile', 0, null]],
    'where the own documents disagree comes first',
  )
  assert.deepEqual(
    Object.fromEntries(suggestions.slice(1).map((s) => [s.text, [s.support, s.wording]])),
    {
      'Name your employer in the headline.': [3, null],
      'Say since when.': [2, 'Nurse since 2015'],
      'Give a number.': [3, null],
      'Name a clinic.': [3, null],
      [scale]: [3, null],
    },
  )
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
  assert.doesNotMatch(after, /noisy ward|Zorblatt|Quillon/)

  const [{ prompt, taskId }] = provider.calls
  assert.match(prompt, /noisy ward/)
  assert.ok(prompt.includes(fields.t5), 'the main résumé is there to compare')
  assert.doesNotMatch(prompt, /Quillon|linkedin\.com/)
  assert.equal((await provider.check(taskId)).state, 'failed', 'its text is cleared')
  const history = JSON.stringify([
    await workflows.getRun('one'),
    await workflows.getRunHistory('one'),
  ])
  assert.doesNotMatch(history, /noisy ward|Zorblatt|Quillon|Lead bullets/)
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
  await savePeerLearning.func({ kysely: db } as never, { studyId, picks: 3, task }, wire)
  assert.deepEqual((await readStudy(db, studyId)).suggestions, before[0].suggestions)
  assert.deepEqual(await rules(), before[1])

  const employer = before[0].suggestions.find(({ text }) => text === 'Name your employer.')!
  await decideSuggestion(db, { id: employer.id, state: 'dismissed' })
  await run('two')
  const { suggestions } = await readStudy(db, studyId)
  assert.deepEqual(suggestions.map(({ text, state }) => `${text} ${state}`).sort(), [
    'Name your employer. dismissed',
    'Open with the outcome. suggested',
    'State the team. suggested',
  ])
  assert.deepEqual(
    (await rules()).map(({ text }) => text),
    ['Open with the outcome.'],
  )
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
  await voteProfile(db, { studyId, url: person(1).url, vote: 0 })
  assert.deepEqual(await run('two'), { outcome: 'failed' })
  assert.deepEqual(await ended(), ['failed', 'too_few_picks'])
  await deleteStudy(db, studyId)
  assert.deepEqual(await run('three'), { outcome: 'deleted' })
  assert.equal(provider.calls.length, 1)
})
