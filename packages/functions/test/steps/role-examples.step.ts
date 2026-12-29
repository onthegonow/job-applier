import assert from 'node:assert/strict'
import { pikkuScenarioStep } from '#pikku/scenarios'
import {
  peerComments,
  peerRole,
  sessionIdeas,
  sessionPeers,
  stylePreference,
} from '../lib/fixtures/areas/peers.js'
import { eventually, page } from '../lib/fixtures/flows/calls.js'

export type StudyRef = { studyId: string }
const { comments } = peerComments(sessionPeers.length)
const picked = comments.filter(({ pick }) => pick === 'use').length

export const asksToStudyARole = pikkuScenarioStep<void, StudyRef & { earlier: string[] }>({
  name: 'asksToStudyARole',
  description: 'asks for examples of people who hold the role',
  virtualUser: true,
  default: async (_services, _data, { scenarioStep }) => {
    const { post, request } = page(scenarioStep)
    const earlier = (await post('/peers/list', {})).studies.map((study) => JSON.stringify(study))
    const { study, started } = await post('/peers/start', { ...peerRole, origin: 'page' })
    assert.equal(started, true)
    const early = await request('POST', '/peers/learn', { studyId: study.id })
    assert.equal(early.status, 409, 'nothing is compared before three examples are picked')
    return { studyId: study.id, earlier }
  },
})

export const losesTheSignIn = pikkuScenarioStep<void, { linkedin: string }>({
  name: 'losesTheSignIn',
  description: 'uses Job Applier’s own browser, and LinkedIn signed it out',
  virtualUser: true,
  default: async (_services, _data, { scenarioStep }) => {
    const { post } = page(scenarioStep)
    await post('/browser/setup', { use: 'background' })
    const { linkedin } = await post('/browser/setup', { check: true })
    assert.equal(linkedin, 'signed_out')
    return { linkedin }
  },
})

export const signsInAgain = pikkuScenarioStep<void, { told: number }>({
  name: 'signsInAgain',
  description: 'was told once that their own browser went on, signs in, and the notice is gone',
  virtualUser: true,
  default: async (_services, _data, { scenarioStep }) => {
    const { post } = page(scenarioStep)
    const notices = async () =>
      (await post('/editor/actions', {})).items.filter(({ kind }) => kind.startsWith('browserS'))
    assert.deepEqual(
      (await notices()).map(({ kind }) => kind),
      ['browserSignIn'],
    )
    const { done } = await post('/editor/actions', {})
    const told = done.filter(({ kind }) => kind === 'browserFallback')
    assert.equal(told.length, 1)
    await post('/browser/setup', { signIn: true })
    await eventually('the sign-in to be noticed', async () => {
      const { linkedin } = await post('/browser/setup', {})
      return linkedin === 'signed_in'
    })
    assert.deepEqual(await notices(), [])
    await post('/browser/setup', { use: 'person' })
    return { told: told.length }
  },
})

export const seesEveryoneRead = pikkuScenarioStep<StudyRef, { read: number }>({
  name: 'seesEveryoneRead',
  description: 'sees that everyone found was read, with the assistant’s pick and comment on each',
  virtualUser: true,
  default: async (_services, { studyId }, { scenarioStep }) => {
    const { post } = page(scenarioStep)
    const { study, ownProfile, profiles } = await eventually('the study to be ready', async () => {
      const now = await post('/peers/read', { studyId })
      assert.equal(now.study.problem, null)
      return now.study.commentState === 'done' && now
    })
    const all = sessionPeers.length
    assert.deepEqual(study.counts, { found: all, read: all, up: 0, down: 0, picked })
    assert.deepEqual([ownProfile, study.canLearn, study.commentState], [true, true, 'done'])
    assert.ok(profiles.every((each) => each.agentPick && each.agentComment && !each.vote))
    return { read: study.counts.read }
  },
})

export const votesOnTheExamples = pikkuScenarioStep<StudyRef, { up: number; down: number }>({
  name: 'votesOnTheExamples',
  description: 'agrees with the assistant on two examples, which starts nothing',
  virtualUser: true,
  default: async (_services, { studyId }, { scenarioStep }) => {
    const { post } = page(scenarioStep)
    const { profiles } = await post('/peers/read', { studyId })
    for (const vote of [1, -1] as const) {
      const { url } = profiles.find(({ agentPick }) => agentPick === vote)!
      await post('/peers/vote', { studyId, url, vote })
    }
    const { study } = await post('/peers/read', { studyId })
    const { up, down } = study.counts
    assert.deepEqual([up, down, study.counts.picked, study.learnState], [1, 1, picked, 'done'])
    return { up, down }
  },
})

export const seesTheSuggestions = pikkuScenarioStep<StudyRef, { first: string }>({
  name: 'seesTheSuggestions',
  description: 'sees what to change, with how many examples support it',
  virtualUser: true,
  default: async (_services, { studyId }, { scenarioStep }) => {
    const { post } = page(scenarioStep)
    const learned = await eventually('the suggestions', async () => {
      const now = await post('/peers/read', { studyId })
      assert.notEqual(now.study.learnState, 'failed', String(now.study.problem))
      return now.study.learnState === 'done' && now.suggestions
    })
    const ideas = sessionIdeas.filter(({ support }) => support > 0)
    assert.deepEqual(
      learned.map(({ text, support }) => `${support} ${text}`).sort(),
      [...ideas.map(({ text, support }) => `${support} ${text}`), `3 ${stylePreference}`].sort(),
    )
    const [first] = learned
    assert.ok(first.target === 'linkedin')
    assert.deepEqual([first.options.length, first.recommended, first.choice], [3, 1, null])
    return { first: first.id }
  },
})

export const marksASuggestionDone = pikkuScenarioStep<{ id: string }, { id: string }>({
  name: 'marksASuggestionDone',
  description: 'answers in their own words, which nothing did before, and marks it as done',
  virtualUser: true,
  default: async (_services, { id }, { scenarioStep }) => {
    const { post } = page(scenarioStep)
    const answered = await post('/peers/decide', { id, choice: 'own', ownText: 'My own words' })
    assert.equal(answered.state, 'suggested')
    await post('/peers/decide', { id, done: true })
    return { id }
  },
})

export const findsTheDecisionKept = pikkuScenarioStep<
  StudyRef & { id: string; earlier: string[] },
  { state: string }
>({
  name: 'findsTheDecisionKept',
  description:
    'finds the decision kept, a résumé rule waiting for a yes and older studies unchanged',
  virtualUser: true,
  default: async (_services, { studyId, id, earlier }, { scenarioStep }) => {
    const { post } = page(scenarioStep)
    const { suggestions } = await post('/peers/read', { studyId })
    const mine = suggestions.find((each) => each.id === id)
    assert.ok(mine?.target === 'linkedin')
    assert.deepEqual([mine.state, mine.choice, mine.ownText], ['done', 'own', 'My own words'])
    const others = suggestions.filter((each) => each.target === 'linkedin' && each.id !== id)
    assert.ok(others.every((each) => each.target === 'linkedin' && each.choice === null))
    const { rules } = await post('/editor/rules/list', {})
    assert.equal(rules.find(({ text }) => text === stylePreference)?.status, 'suggested')
    const { studies } = await post('/peers/list', {})
    assert.deepEqual(
      studies.filter((study) => study.id !== studyId).map((study) => JSON.stringify(study)),
      earlier,
    )
    return { state: 'done' }
  },
})
