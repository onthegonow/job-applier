// Outreach on LinkedIn: the assistant finds people, the person approves two messages and takes a
// third back, and the assistant sends the two. Nothing is really sent.
import assert from 'node:assert/strict'
import { jobIds } from '../lib/fixtures/areas/applications.js'
import { account, newcomer, people, send } from '../lib/fixtures/areas/outreach.js'
import type { Flow } from './runner.js'

const jobId = jobIds.outreach
const [connected, regretted] = people
// An approval can be taken back for 15 seconds of the real clock, and nothing shortens that.
const windowMs = 15_000

export const outreach: Flow = {
  name: 'outreach',
  title: 'A person finds people to write to and has approved messages sent',
  async prepare({ env, put }) {
    // The run looks 150 times whether that time is over, so its pauses must add up to more.
    env.LIVE_SERVER_PAUSE_MS = '250'
    // Without the message that waits in the shared files, for a job this tracker does not have.
    put('app/local/outreach/queue.json', JSON.stringify({ boards: {} }))
  },
  async run({ api, assistant, step, until }) {
    const sends: string[] = []
    assistant.on({
      name: 'find people',
      kind: 'browser.read',
      when: /Find 2–5 relevant current employees/,
      answer: { account, leads: [newcomer] },
    })
    assistant.on({
      name: 'send a message',
      kind: 'browser.act',
      when: /Only process supplied recipients/,
      answer: async ({ prompt, step: call }) => {
        await send(prompt, ({ name, input }) => call(name, input as Record<string, unknown>), sends)
        return {}
      },
    })
    const read = () => api.post('/editor/outreach', { jobId, action: 'read' })
    const leadOf = async (id: string) => (await read()).leads.find((lead) => lead.id === id)!
    /** The buttons under a message. They name the revision that the person sees. */
    const press = async (action: 'approve' | 'cancel', id: string) => {
      const { revision, text } = await leadOf(id)
      return api.post('/editor/outreach', { jobId, action, id, revision, text })
    }

    const before = await step('find people', async () => {
      const { leads } = await read()
      assert.equal(leads.length, people.length)
      assert.equal((await api.post('/editor/outreach', { jobId, action: 'find' })).busy, true)
      return until('the people found', async () => {
        const now = await read()
        return !now.busy && now
      })
    })
    assert.equal(before.error, undefined)
    const found = before.leads.filter(({ id }) => !people.some((each) => each.id === id))
    assert.deepEqual(
      found.map(({ id, text, state }) => [id, text, state]),
      [[newcomer.id, newcomer.text, 'draft']],
      'the new person is proposed with a draft',
    )
    assert.ok(before.leads.every(({ state }) => state === 'draft'))

    const approvedAt = await step('approve', async () => {
      await press('approve', regretted.id)
      await press('approve', connected.id)
      await press('approve', newcomer.id)
      const at = Date.now()
      const { leads } = await press('cancel', regretted.id)
      const states = [connected, newcomer, regretted].map(
        ({ id }) => leads.find((lead) => lead.id === id)!.state,
      )
      assert.deepEqual(states, ['queued', 'queued', 'draft'])
      return at
    })
    assert.deepEqual(sends, [])

    const after = await step('send', () =>
      until(
        'both messages to be sent',
        async () => {
          const now = await read()
          const states = [connected, newcomer].map(
            ({ id }) => now.leads.find((lead) => lead.id === id)!.state,
          )
          assert.ok(!states.some((state) => state === 'uncertain' || state === 'blocked'))
          return states.every((state) => state === 'sent') && now
        },
        45_000,
      ),
    )
    assert.deepEqual(assistant.names(), ['find people', 'send a message', 'send a message'])
    assert.deepEqual(
      sends.sort(),
      [connected, newcomer].map(({ id, text }) => `${id} ${text}`).sort(),
      'each approved text once, as it was approved',
    )
    for (const { id } of [connected, newcomer]) {
      const { claimedAt, sentAt } = after.leads.find((lead) => lead.id === id)!
      assert.ok(claimedAt! >= approvedAt + windowMs - 1000, 'it could be taken back until then')
      assert.ok(sentAt! >= claimedAt!)
    }
    assert.deepEqual(
      [connected, newcomer].map(({ id }) => after.leads.find((l) => l.id === id)!.invite),
      [false, true],
    )
    const others = after.leads.filter(({ state }) => state !== 'sent')
    assert.deepEqual(
      others.map(({ id, state }) => [id, state]),
      people.slice(1).map(({ id }) => [id, 'draft']),
      'the one taken back and the rest are still drafts',
    )
    assert.deepEqual(
      [after.today.messages.sent, after.today.invitations.sent],
      [before.today.messages.sent + 1, before.today.invitations.sent + 1],
    )
  },
}
