import assert from 'node:assert/strict'
import { pikkuScenarioStep, requireScenarioEnv } from '#pikku/scenarios'
import { jobIds } from '../lib/fixtures/areas/applications.js'
import { replyProposal as proposal } from '../lib/fixtures/flows/answers.js'
import { eventually, page, plugin } from '../lib/fixtures/flows/calls.js'
import { guardedFetch } from '../lib/fixtures/flows/folders.js'
import { interviewRequest, requestMailbox as mailbox } from '../lib/fixtures/flows/seeds.js'

const jobId = jobIds.applied
const edited = 'PRIVATE edited draft'

type Page = ReturnType<typeof page>
const replies = async ({ post }: Page) => (await post('/interviews/replies', {})).replies
const onlyReply = async (app: Page) => {
  const all = await replies(app)
  assert.equal(all.length, 1, 'one reply for one request')
  return all[0]
}
const asked = async ({ post }: Page) =>
  (await post('/editor/actions', {})).items.filter(({ kind }) => kind === 'interviewReply')

export type ReplyRef = { id: string }

export const gotAnInterviewRequest = pikkuScenarioStep<void, { mailbox: string }>({
  name: 'gotAnInterviewRequest',
  description: 'has mail that asks for an interview, and no reply to it yet',
  virtualUser: true,
  default: async (_services, _data, { scenarioStep }) => {
    const app = page(scenarioStep)
    assert.deepEqual(await replies(app), [])
    // Only replies here. The mail check has a scenario of its own.
    await app.post('/editor/refresh/intervals', { email: 0 })
    await app.post('/editor/mail/settings', { mailbox })
    return { mailbox }
  },
})

export const isAskedAboutTheReply = pikkuScenarioStep<void, ReplyRef & { revision: number }>({
  name: 'isAskedAboutTheReply',
  description: 'is asked about the reply that the assistant drafted',
  virtualUser: true,
  default: async (_services, _data, { scenarioStep }) => {
    const app = page(scenarioStep)
    const [waiting] = await eventually('the reply to wait for the person', async () => {
      const now = await asked(app)
      return now.length > 0 && now
    })
    const { id, revision, ...drafted } = await onlyReply(app)
    assert.deepEqual(
      [drafted.state, drafted.jobId, drafted.sender, drafted.draft, drafted.times],
      ['review', jobId, interviewRequest.sender, proposal.draft, proposal.times],
    )
    assert.deepEqual([waiting.jobId, waiting.focus], [jobId, 'reply:' + id])
    return { id, revision }
  },
})

export const isShownTheReply = pikkuScenarioStep<ReplyRef, { state: string }>({
  name: 'isShownTheReply',
  description: 'the main thread shows the reply in the window the person has open',
  virtualUser: true,
  default: async (_services, { id }, { scenarioStep }) => {
    const { post } = page(scenarioStep)
    const { apiUrl } = requireScenarioEnv(scenarioStep)
    // The open window, which hears of it over the app's own stream.
    const left = new AbortController()
    const stream = await guardedFetch(
      new Request(apiUrl + '/editor/open-page/window', { signal: left.signal }),
    )
    const asked = plugin().tool<{ state: string; shows: { page: string } }>('openPage', {
      page: 'interviews',
      focus: 'reply:' + id,
    })
    let text = ''
    for await (const part of stream.body!.pipeThrough(new TextDecoderStream())) {
      text += part
      if (/^data: .+\n\n/m.test(text)) break
    }
    left.abort()
    const request = JSON.parse(/^data: (.+)$/m.exec(text)![1])
    assert.deepEqual([request.to, request.search], ['/app/interviews', { focus: 'reply:' + id }])
    assert.deepEqual(await post('/editor/open-page', { id: request.id }), { yours: true })
    const shows = { path: request.to, tab: null, jobId: null, heading: 'Interviews', busy: null }
    await post('/editor/open-page', { id: request.id, shows })
    const { state, shows: at } = await asked
    assert.deepEqual([state, at.page], ['open', 'interviews'])
    return { state }
  },
})

export const editsTheReply = pikkuScenarioStep<
  ReplyRef & { revision: number },
  ReplyRef & { revision: number }
>({
  name: 'editsTheReply',
  description: 'edits the reply, and a yes for the draft before the edit is refused',
  virtualUser: true,
  default: async (_services, { id, revision }, { scenarioStep }) => {
    const { post, request } = page(scenarioStep)
    const saved = await post('/interviews/reply-draft', { id, revision, draft: edited })
    const decision = { id, approve: true, revision }
    const { status } = await request('POST', '/interviews/reply-decision', decision)
    assert.equal(status, 409)
    return { id, revision: saved.revision }
  },
})

export const approvesTheReply = pikkuScenarioStep<ReplyRef & { revision: number }, ReplyRef>({
  name: 'approvesTheReply',
  description: 'approves the edited reply',
  virtualUser: true,
  default: async (_services, { id, revision }, { scenarioStep }) => {
    const decision = { id, approve: true, revision }
    const answer = await page(scenarioStep).request('POST', '/interviews/reply-decision', decision)
    assert.equal(answer.status, 200)
    return { id }
  },
})

export const approvedTextWasSent = pikkuScenarioStep<{ prompts: string[] }, { sent: string }>({
  name: 'approvedTextWasSent',
  description: 'the assistant was given the edited text to send, and not its own draft',
  default: async (_services, { prompts: [prompt] }) => {
    assert.ok(prompt.includes(edited) && !prompt.includes(proposal.draft))
    return { sent: edited }
  },
})

export const seesTheReplySent = pikkuScenarioStep<ReplyRef, { state: string }>({
  name: 'seesTheReplySent',
  description: 'sees the one reply as sent and is asked nothing more',
  virtualUser: true,
  default: async (_services, { id }, { scenarioStep }) => {
    const app = page(scenarioStep)
    const sent = await eventually('the reply to be sent', async () => {
      const now = await onlyReply(app)
      assert.ok(now.state === 'sending' || now.state === 'sent', now.state)
      return now.state === 'sent' && now
    })
    assert.deepEqual([sent.id, sent.draft], [id, edited])
    assert.deepEqual(await asked(app), [])
    return { state: sent.state }
  },
})
