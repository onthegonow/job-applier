// A reply to an interview request: the assistant reads the calendar and drafts, the person edits and
// approves, and the reply is sent once and then found in the sent mail. Nothing is really sent.
import assert from 'node:assert/strict'
import { saveMail } from '../../src/mail/mail-store.js'
import { jobIds } from '../lib/fixtures/areas/applications.js'
import { replyAnswers } from '../lib/fixtures/areas/interviews.js'
import { mailbox, mailItem } from '../lib/fixtures/areas/mail.js'
import type { Flow } from './runner.js'

const jobId = jobIds.applied
const request = mailItem('interview-request', {
  ...{ state: 'filed', jobId, movesForward: 'yes', sentAt: Date.now() - 3_600_000 },
})
const edited = 'PRIVATE edited draft'

export const interviewReply: Flow = {
  name: 'interview-reply',
  title: 'A person answers an interview request with a reply the assistant drafted',
  prepare: ({ seed }) => seed((db) => saveMail(db, mailbox, [request])),
  async run({ api, assistant, schedule, step, until }) {
    const proposal = replyAnswers.proposal(mailbox)
    assistant.on({ name: 'propose', kind: 'connector.calendar.read', answer: proposal })
    assistant.on({ name: 'send', kind: 'connector.gmail.send', answer: replyAnswers.sent })
    assistant.on({
      name: 'look in the sent mail',
      kind: 'connector.gmail.read',
      answer: replyAnswers.inSentMail(mailbox, true),
    })
    const replies = async () => (await api.post('/interviews/replies', {})).replies
    const only = async () => {
      const all = await replies()
      assert.equal(all.length, 1, 'one reply for one request')
      return all[0]
    }
    const asked = async () =>
      (await api.post('/editor/actions', {})).items.filter(({ kind }) => kind === 'interviewReply')

    const drafted = await step('prepare the reply', async () => {
      assert.deepEqual(await replies(), [])
      await api.post('/editor/mail/settings', { mailbox })
      await schedule('pollInbox')
      await until('the reply to wait for the person', async () => (await asked()).length > 0)
      return only()
    })
    const { id, revision } = drafted
    assert.deepEqual(
      [drafted.state, drafted.jobId, drafted.sender, drafted.draft, drafted.times],
      ['review', jobId, request.sender, proposal.draft, proposal.times],
    )
    const [waiting] = await asked()
    assert.deepEqual([waiting.jobId, waiting.focus], [jobId, 'reply:' + id])

    await step('edit and approve', async () => {
      const saved = await api.post('/interviews/reply-draft', { id, revision, draft: edited })
      const decide = (revision: number) =>
        api.request('POST', '/interviews/reply-decision', { id, approve: true, revision })
      assert.equal((await decide(revision)).status, 409, 'a yes for the draft before the edit')
      assert.deepEqual(assistant.names(), ['propose'], 'nothing is sent before the yes')
      assert.equal((await decide(saved.revision)).status, 200)
    })

    await step('send once', async () => {
      await until('the reply to be sent', async () => {
        const { state } = await only()
        assert.ok(state === 'sending' || state === 'sent', state)
        return state === 'sent'
      })
      assert.deepEqual(await asked(), [])
      // The next look at the mail finds the same request, and starts nothing for it.
      await schedule('pollInbox')
      await until('no task to be left', async () => !(await assistant.work()))
      const sent = await only()
      assert.deepEqual([sent.id, sent.state, sent.draft], [id, 'sent', edited])
      assert.deepEqual(assistant.names(), ['propose', 'send', 'look in the sent mail'])
      const { prompt } = assistant.answered[1]
      assert.ok(prompt.includes(edited) && !prompt.includes(proposal.draft), 'the approved text')
    })
  },
}
