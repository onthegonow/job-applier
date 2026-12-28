// Role examples: the assistant finds and reads people who hold a role, the person votes, and the
// app suggests what to change from the ones they liked. Copy this file for a new flow.
import assert from 'node:assert/strict'
import {
  ownFound,
  peerRead,
  peerRole,
  sessionIdeas,
  sessionPeers,
  sessionVotes,
} from '../lib/fixtures/areas/peers.js'
import type { Flow } from './runner.js'

// The ideas that rest on examples. The others compare the profile with a résumé.
const ideas = sessionIdeas.filter(({ support }) => support > 0)
const numbers = (count: number) => Array.from({ length: count }, (_, i) => i + 1)
const preference = 'Lead bullets with the scale of the product or team.'

export const roleExamples: Flow = {
  name: 'role-examples',
  title: 'A person learns from people who hold the role they want',
  async run({ api, assistant, step, until }) {
    assistant.on({
      name: 'find people',
      kind: 'browser.read',
      when: /Return only JSON \{"people":/,
      answer: { people: sessionPeers },
    })
    assistant.on({
      name: 'read profiles',
      kind: 'browser.read',
      when: /Return only JSON \{"profiles":/,
      // Only the people this task names, as a real worker would.
      answer: ({ prompt }) => ({
        profiles: sessionPeers.filter(({ url }) => prompt.includes(url)),
      }),
    })
    assistant.on({
      name: 'read own profile',
      kind: 'browser.read',
      when: /Return only JSON \{"profile":/,
      answer: { profile: peerRead(ownFound) },
    })
    assistant.on({
      name: 'learn',
      kind: 'text',
      when: /Return only JSON \{"disagreements":/,
      answer: {
        disagreements: [],
        linkedin: ideas.map(({ section, text, wording, support }) => ({
          section,
          text,
          wording,
          examples: numbers(support),
        })),
        resume: [{ kind: 'style', section: 'bullet', text: preference, examples: numbers(3) }],
      },
    })
    const before = (await api.post('/peers/list', {})).studies

    const { studyId, read } = await step('study the role', async () => {
      const { study, started } = await api.post('/peers/start', { ...peerRole, origin: 'page' })
      assert.equal(started, true)
      const studyId = study.id
      const read = await until('the study to be ready', async () => {
        const now = await api.post('/peers/read', { studyId })
        assert.equal(now.study.problem, null)
        return now.study.state === 'ready' && now
      })
      return { studyId, read }
    })
    const all = sessionPeers.length
    assert.deepEqual(read.study.counts, { found: all, read: all, up: 0, down: 0 })
    assert.deepEqual([read.ownProfile, read.study.canLearn], [true, false])
    const batches = Array.from({ length: Math.ceil(all / 3) }, () => 'read profiles')
    assert.deepEqual(assistant.names(), ['find people', ...batches, 'read own profile'])

    await step('vote', async () => {
      const early = await api.request('POST', '/peers/learn', { studyId })
      assert.equal(early.status, 409, 'nothing is learned before three examples are voted up')
      for (const vote of sessionVotes) await api.post('/peers/vote', { studyId, ...vote })
      const { study } = await api.post('/peers/read', { studyId })
      assert.deepEqual([study.counts.up, study.counts.down, study.canLearn], [5, 2, true])
    })

    const learned = await step('learn from the votes', async () => {
      await api.post('/peers/learn', { studyId })
      return until('the suggestions', async () => {
        const now = await api.post('/peers/read', { studyId })
        assert.notEqual(now.study.learnState, 'failed', String(now.study.problem))
        return now.study.learnState === 'done' && now.suggestions
      })
    })
    assert.equal(assistant.names().at(-1), 'learn')
    assert.deepEqual(
      learned.map(({ text, support }) => `${support} ${text}`).sort(),
      [...ideas.map(({ text, support }) => `${support} ${text}`), `3 ${preference}`].sort(),
    )

    await step('decide', async () => {
      const [first] = learned
      await api.post('/peers/decide', { id: first.id, state: 'done' })
      const { suggestions } = await api.post('/peers/read', { studyId })
      assert.equal(suggestions.find(({ id }) => id === first.id)?.state, 'done')
      // What is learned for the résumé waits for the person's yes.
      const { rules } = await api.post('/editor/rules/list', {})
      assert.equal(rules.find(({ text }) => text === preference)?.status, 'suggested')
      const { studies } = await api.post('/peers/list', {})
      assert.deepEqual(studies.slice(1), before, 'the earlier study is as it was')
    })
  },
}
