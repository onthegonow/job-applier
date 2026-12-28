import assert from 'node:assert/strict'
import { pikkuScenarioStep } from '#pikku/scenarios'
import {
  peerRole,
  sessionIdeas,
  sessionPeers,
  sessionVotes,
  stylePreference,
} from '../lib/fixtures/areas/peers.js'
import { eventually, page } from '../lib/fixtures/flows/calls.js'

export type StudyRef = { studyId: string }

export const asksToStudyARole = pikkuScenarioStep<void, StudyRef & { earlier: string[] }>({
  name: 'asksToStudyARole',
  description: 'asks for examples of people who hold the role',
  virtualUser: true,
  default: async (_services, _data, { scenarioStep }) => {
    const { post } = page(scenarioStep)
    const earlier = (await post('/peers/list', {})).studies.map((study) => JSON.stringify(study))
    const { study, started } = await post('/peers/start', { ...peerRole, origin: 'page' })
    assert.equal(started, true)
    return { studyId: study.id, earlier }
  },
})

export const seesEveryoneRead = pikkuScenarioStep<StudyRef, { read: number }>({
  name: 'seesEveryoneRead',
  description: 'sees that everyone found was read',
  virtualUser: true,
  default: async (_services, { studyId }, { scenarioStep }) => {
    const { post } = page(scenarioStep)
    const { study, ownProfile } = await eventually('the study to be ready', async () => {
      const now = await post('/peers/read', { studyId })
      assert.equal(now.study.problem, null)
      return now.study.state === 'ready' && now
    })
    const all = sessionPeers.length
    assert.deepEqual(study.counts, { found: all, read: all, up: 0, down: 0 })
    assert.deepEqual([ownProfile, study.canLearn], [true, false])
    return { read: study.counts.read }
  },
})

export const votesOnTheExamples = pikkuScenarioStep<StudyRef, { up: number; down: number }>({
  name: 'votesOnTheExamples',
  description: 'votes on the examples, and can learn only after that',
  virtualUser: true,
  default: async (_services, { studyId }, { scenarioStep }) => {
    const { post, request } = page(scenarioStep)
    const early = await request('POST', '/peers/learn', { studyId })
    assert.equal(early.status, 409, 'nothing is learned before three examples are voted up')
    for (const vote of sessionVotes) await post('/peers/vote', { studyId, ...vote })
    const { study } = await post('/peers/read', { studyId })
    assert.deepEqual([study.counts.up, study.counts.down, study.canLearn], [5, 2, true])
    return { up: study.counts.up, down: study.counts.down }
  },
})

export const asksWhatToLearn = pikkuScenarioStep<StudyRef, StudyRef>({
  name: 'asksWhatToLearn',
  description: 'asks what the liked examples have in common',
  virtualUser: true,
  default: async (_services, { studyId }, { scenarioStep }) => {
    await page(scenarioStep).post('/peers/learn', { studyId })
    return { studyId }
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
    return { first: learned[0].id }
  },
})

export const marksASuggestionDone = pikkuScenarioStep<{ id: string }, { id: string }>({
  name: 'marksASuggestionDone',
  description: 'marks a suggestion as done',
  virtualUser: true,
  default: async (_services, { id }, { scenarioStep }) => {
    await page(scenarioStep).post('/peers/decide', { id, state: 'done' })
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
    const state = suggestions.find((each) => each.id === id)?.state
    assert.equal(state, 'done')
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
