import assert from 'node:assert/strict'
import { pikkuScenarioStep } from '#pikku/scenarios'
import { jobIds } from '../lib/fixtures/areas/applications.js'
import {
  byHand,
  earlier,
  messagePattern,
  newcomer,
  people,
} from '../lib/fixtures/areas/outreach.js'
import { eventually, page } from '../lib/fixtures/flows/calls.js'
import { approvalSeconds } from '../lib/fixtures/flows/folders.js'

const jobId = jobIds.outreach
const [connected, regretted, written, accepted] = people

type Page = ReturnType<typeof page>
const read = ({ post }: Page) => post('/editor/outreach', { jobId, action: 'read' })
const leadOf = async (app: Page, id: string) =>
  (await read(app)).leads.find((lead) => lead.id === id)!
/** The buttons under a message. They name the revision that the person sees. */
const press = async (app: Page, action: 'approve' | 'cancel', id: string) => {
  const { revision, text } = await leadOf(app, id)
  return app.post('/editor/outreach', { jobId, action, id, revision, text })
}
const windowMs = approvalSeconds * 1000

export const asksForPeople = pikkuScenarioStep<void, { known: number }>({
  name: 'asksForPeople',
  description: 'asks for people to write to at the employer',
  virtualUser: true,
  default: async (_services, _data, { scenarioStep }) => {
    const app = page(scenarioStep)
    const { leads } = await read(app)
    assert.equal(leads.length, people.length)
    assert.equal((await app.post('/editor/outreach', { jobId, action: 'find' })).busy, true)
    return { known: leads.length }
  },
})

export type SentToday = { messages: number; invitations: number }

export const seesSomebodyNew = pikkuScenarioStep<void, SentToday>({
  name: 'seesSomebodyNew',
  description: 'sees somebody new with a draft, and no other message changed',
  virtualUser: true,
  default: async (_services, _data, { scenarioStep }) => {
    const app = page(scenarioStep)
    const now = await eventually('the people found, and a draft for the new one', async () => {
      const now = await read(app)
      return !now.busy && now.leads.some(({ id, text }) => id === newcomer.id && text) && now
    })
    // The draft is the note written by hand, and says so.
    const { from } = now.leads.find(({ id }) => id === newcomer.id)!
    assert.deepEqual([from?.name, from?.same], [written.name, true])
    assert.equal(now.error, undefined)
    const { company, relation } = now.leads.find(({ id }) => id === newcomer.id)!
    assert.deepEqual([company, relation], ['Plumb Invented', 'unknown'], 'never a guess')
    const found = now.leads.filter(({ id }) => !people.some((each) => each.id === id))
    assert.deepEqual(
      found.map(({ id, text, state }) => [id, text, state]),
      [[newcomer.id, newcomer.text, 'draft']],
    )
    assert.ok(now.leads.every(({ id, state }) => id === written.id || state === 'draft'))
    const { messages, invitations } = now.today
    return { messages: messages.sent, invitations: invitations.sent }
  },
})

export type Approval = { approvedAt: number }

export const approvesAndTakesOneBack = pikkuScenarioStep<void, Approval>({
  name: 'approvesAndTakesOneBack',
  description: 'approves three messages and takes one back in time',
  virtualUser: true,
  default: async (_services, _data, { scenarioStep }) => {
    const app = page(scenarioStep)
    await press(app, 'approve', regretted.id)
    await press(app, 'approve', connected.id)
    await press(app, 'approve', newcomer.id)
    const approvedAt = Date.now()
    const { leads } = await press(app, 'cancel', regretted.id)
    const states = [connected, newcomer, regretted].map(
      ({ id }) => leads.find((lead) => lead.id === id)!.state,
    )
    assert.deepEqual(states, ['queued', 'queued', 'draft'])
    return { approvedAt }
  },
})

export const approvedMessagesWentOut = pikkuScenarioStep<{ notes: string[] }, { sent: number }>({
  name: 'approvedMessagesWentOut',
  description: 'each approved text went out once, as it was approved',
  default: async (_services, { notes }) => {
    assert.deepEqual(
      [...notes].sort(),
      [connected, newcomer].map(({ id, text }) => `${id} ${text}`).sort(),
    )
    return { sent: notes.length }
  },
})

export const seesTheMessagesSent = pikkuScenarioStep<Approval & SentToday, SentToday>({
  name: 'seesTheMessagesSent',
  description:
    'sees two messages sent, not before they could be taken back, and the rest as drafts',
  virtualUser: true,
  default: async (_services, { approvedAt, messages, invitations }, { scenarioStep }) => {
    const app = page(scenarioStep)
    const after = await eventually('both messages to be sent', async () => {
      const now = await read(app)
      const states = [connected, newcomer].map(
        ({ id }) => now.leads.find((lead) => lead.id === id)!.state,
      )
      assert.ok(!states.some((state) => state === 'uncertain' || state === 'blocked'))
      return states.every((state) => state === 'sent') && now
    })
    const sent = [connected, newcomer].map(({ id }) => after.leads.find((l) => l.id === id)!)
    for (const { claimedAt, sentAt } of sent) {
      assert.ok(claimedAt! >= approvedAt + windowMs - 1000, 'it could be taken back until then')
      assert.ok(sentAt! >= claimedAt!)
    }
    assert.deepEqual(
      sent.map(({ invite }) => invite),
      [false, true],
    )
    assert.deepEqual(
      after.leads.filter(({ state }) => state !== 'sent').map(({ id, state }) => [id, state]),
      people.slice(1).map(({ id }) => [id, id === written.id ? 'replied' : 'draft']),
      'the one taken back and the rest are still drafts',
    )
    const today = {
      messages: after.today.messages.sent,
      invitations: after.today.invitations.sent,
    }
    assert.deepEqual(today, { messages: messages + 1, invitations: invitations + 1 })
    // The two notes are approved messages now. The one taken back and the direct message are not.
    const { rows } = await app.post('/editor/requirement-lines', { jobId, document: 'message' })
    assert.deepEqual(rows.map(({ text, message }) => [text, message?.outcome]).sort(), [
      [newcomer.text, 'sent'],
      [byHand.text, 'replied'],
      [earlier.text, 'sent'],
    ])
    // Why they wrote it so can still be said, and changes nothing else.
    const { revision } = await leadOf(app, newcomer.id)
    const reason = 'Short, because we never met.'
    await app.post('/editor/outreach', { jobId, action: 'reason', id: newcomer.id, reason })
    const said = await leadOf(app, newcomer.id)
    assert.deepEqual([said.reason, said.revision, said.state], [reason, revision, 'sent'])
    return today
  },
})

export const switchesOnTheLearnedRule = pikkuScenarioStep<void, { messages: number }>({
  name: 'switchesOnTheLearnedRule',
  description: 'sees what their three messages have in common, switched off, and switches it on',
  virtualUser: true,
  default: async (_services, _data, { scenarioStep }) => {
    const { post } = page(scenarioStep)
    const waiting = async () =>
      (await post('/editor/actions', {})).items.find(({ kind }) => kind === 'rulesReady')
    const { rules } = await eventually('the rule', async () => {
      const now = await post('/editor/rules/list', {})
      return now.rules.some(({ personGroup }) => personGroup) && now
    })
    const learned = rules.filter(({ personGroup }) => personGroup)
    assert.deepEqual(
      learned.map(({ text, status, personGroup }) => [text, status, personGroup]),
      [[messagePattern, 'suggested', 'hiring manager']],
    )
    const [{ ruleId, messages }] = learned
    const from = [earlier, written, newcomer].map(({ name }) => name)
    assert.deepEqual(messages.map(({ name }) => name).sort(), from.sort())
    assert.equal((await waiting())?.focus, 'rule:' + ruleId)
    await post('/editor/rules/switch', { ruleId, on: true })
    assert.equal(await waiting(), undefined, 'it is answered')
    const after = (await post('/editor/rules/list', {})).rules.find(
      (rule) => rule.ruleId === ruleId,
    )
    assert.equal(after?.status, 'on')
    return { messages: messages.length }
  },
})

export const seesWhatWasSentByHand = pikkuScenarioStep<void, { state: string }>({
  name: 'seesWhatWasSentByHand',
  description:
    'sees what they wrote by hand in place of the draft, with the reply, and cannot send it again',
  virtualUser: true,
  default: async (_services, _data, { scenarioStep }) => {
    const app = page(scenarioStep)
    const now = await eventually('the check to end', async () => {
      const lead = await leadOf(app, written.id)
      return lead.state !== 'draft' && lead
    })
    assert.deepEqual([now.state, now.text, now.reply], ['replied', byHand.text, byHand.reply])
    const { status } = await app.request('POST', '/editor/outreach', {
      data: { jobId, action: 'approve', id: now.id, revision: now.revision, text: now.text },
    })
    assert.ok(status >= 400)
    const { state, connection, text } = await leadOf(app, accepted.id)
    assert.deepEqual([state, connection, text], ['draft', 'connected', accepted.text])
    return { state: now.state }
  },
})
