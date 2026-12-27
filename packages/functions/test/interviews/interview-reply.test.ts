import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { InMemoryWorkflowService } from '@pikku/core/services/in-memory-workflow'
import { pikkuServices } from '#pikku/setup'
import {
  checkTextTask,
  checkUsageLimit,
  clearTextTask,
} from '../../src/functions/assistant/text-task.function.js'
import * as steps from '../../src/functions/interviews/schedule.function.js'
import { pickTextProvider } from '../../src/functions/providers/provider.function.js'
import { openReplies, repliesForPerson } from '../../src/interviews/interview-reply.js'
import { interviewReplyApproval } from '../../src/interviews/interview-reply.schemas.js'
import { saveMail } from '../../src/mail/mail-store.js'
import { MailItem } from '../../src/mail/mail.schemas.js'
import { setProviderForTests } from '../../src/providers/registry.js'
import { interviewReplyGate } from '../../src/wirings/interview-reply.workflow.js'
import { appDatabase } from '../lib/fixtures/synthetic.js'
import { fakeProvider, type FakeReply } from '../providers/fake-provider.js'
import '../../.pikku/pikku-bootstrap.gen.js'

const mailbox = 'test@example.org'
const quiet = () => {}
const logger = { info: quiet, warn: quiet, error: quiet, debug: quiet, trace: quiet }
const soon = new Date(Date.now() + 2 * 24 * 3600_000).toISOString()
const later = new Date(Date.now() + 2 * 24 * 3600_000 + 45 * 60_000).toISOString()
const proposal: FakeReply = {
  answer: JSON.stringify({
    mailbox,
    times: [{ start: soon, end: later }],
    draft: 'PRIVATE first draft',
  }),
}
const sent: FakeReply = { answer: '{"sent":true}' }
const inSentMail = (found: boolean): FakeReply => ({ answer: JSON.stringify({ mailbox, found }) })
const limit: FakeReply = {
  error: { code: 'quota', message: 'Synthetic.', effects: 'none', resumeAt: Date.now() + 1000 },
}

/** The compiled workflow and its real steps, with a scripted assistant and the pauses skipped. */
async function prepared(t: TestContext, script: FakeReply[]) {
  const provider = fakeProvider(script)
  setProviderForTests(provider)
  t.after(() => setProviderForTests(null))
  const db = await appDatabase(t)
  const workflows = new InMemoryWorkflowService()
  const services = { kysely: db, logger, workflowService: workflows } as never
  await pikkuServices(async () => ({}))({} as never, services)
  const all = { ...steps, pickTextProvider, checkTextTask, checkUsageLimit, clearTextTask }
  const rpc = {
    rpcWithWire: (name: keyof typeof all, data: never, wire: never) =>
      (all[name].func as (...args: never[]) => unknown)(services, data, wire),
  }
  t.mock.method(globalThis, 'setTimeout', (run: () => void) => setImmediate(run))

  await db
    .insertInto('jobApplierApplications')
    .values({
      jobId: '1',
      version: 1,
      dataJson: JSON.stringify({
        completed: [],
        status: 'Applied',
        applied: '2019-12-01',
        selected: false,
        notes: '',
        lead: '',
        profile: '',
        message: '',
        requests: [],
        lastAction: '',
      }),
    })
    .execute()
  await saveMail(db, mailbox, [
    MailItem.parse({
      messageId: 'm-1',
      threadId: 't-1',
      direction: 'received',
      sentAt: Date.now() - 3600_000,
      sender: 'Recruiter <recruiter@example.org>',
      subject: 'Synthetic subject',
      kind: 'interview_requested',
      summary: 'Synthetic summary',
      jobId: '1',
      candidates: [],
      state: 'filed',
      movesForward: 'yes',
    }),
  ])
  const [{ id }] = await openReplies(db, mailbox)
  let failure: unknown
  const start = (runId: string) =>
    workflows
      .startWorkflow(
        'interviewReply',
        { replyId: id, jobId: '1' },
        { type: 'internal' },
        rpc as never,
        {
          inline: true,
          runId,
        },
      )
      .catch((error: unknown) => void (failure = error))
  /** Looks until `done` says so, for at most two seconds. */
  const reach = async <T>(what: string, done: () => Promise<T | false | undefined>) => {
    for (let tries = 0; tries < 1000; tries++) {
      const found = await done()
      if (found) return found
      await sleep(2)
    }
    const history = await workflows.getRunHistory('run')
    const steps = history.map((s) => [s.stepName, s.status, s.error])
    return assert.fail(what + ': ' + String(failure) + JSON.stringify(steps))
  }
  const settled = (runId: string) =>
    reach('the run to end', async () => {
      const run = (await workflows.getRun(runId))!
      return !['running', 'suspended'].includes(run.status) && run
    })
  const atGate = (runId: string) =>
    reach('the gate', async () =>
      (await workflows.getRunHistory(runId)).some((step) =>
        step.stepName.endsWith(interviewReplyApproval),
      ),
    )
  await start('run')
  await atGate('run')
  const call = (name: keyof typeof steps, data: unknown) =>
    (steps[name].func as (...args: unknown[]) => Promise<unknown>)(services, data, {})
  const decide = (approve: boolean, revision: number) =>
    call('decideInterviewReply', { id, approve, revision })
  const row = () =>
    db.selectFrom('jobApplierInterviewReplies').selectAll().executeTakeFirstOrThrow()
  const waiting = async () => (await repliesForPerson(db, workflows)).map((each) => each.state)
  const asked = () => provider.calls.map((each) => each.capability)
  return { db, workflows, provider, id, start, settled, call, decide, row, waiting, asked }
}

void test('nothing is sent without a yes for the saved draft, and an approved reply goes out once', async (t) => {
  const app = await prepared(t, [proposal, limit, sent, inSentMail(true)])
  assert.equal(interviewReplyGate, interviewReplyApproval)
  // The run waits at the gate with the proposal saved, and only the calendar was read.
  assert.deepEqual(app.asked(), ['connector.calendar.read'])
  assert.deepEqual(await app.waiting(), ['review'])
  assert.deepEqual(
    [(await app.row()).draft, (await app.row()).revision],
    ['PRIVATE first draft', 1],
  )

  // An edit is a new revision. A yes for the draft as it was is refused, and so is a stale edit.
  const edit = { id: app.id, revision: 1, draft: 'PRIVATE edited draft' }
  assert.deepEqual(await app.call('saveInterviewReplyDraft', edit), { revision: 2 })
  await assert.rejects(app.call('saveInterviewReplyDraft', edit), { name: 'ConflictError' })
  await assert.rejects(app.decide(true, 1), { name: 'ConflictError' })
  assert.deepEqual(app.asked(), ['connector.calendar.read'])
  assert.equal((await app.workflows.getRun('run'))!.status, 'suspended')

  await app.decide(true, 2)
  assert.deepEqual((await app.settled('run')).output, { outcome: 'sent' })
  // A usage limit before any worker had the send is waited out, and the same task is asked again.
  assert.deepEqual(app.asked(), [
    'connector.calendar.read',
    'connector.gmail.send',
    'connector.gmail.send',
    'connector.gmail.read',
  ])
  const [, first, second] = app.provider.calls
  assert.equal(first.taskId, second.taskId)
  assert.match(second.prompt, /PRIVATE edited draft/)
  assert.doesNotMatch(second.prompt, /first draft/)
  assert.deepEqual([(await app.row()).outcome, (await app.row()).settledBy], ['sent', 'check'])
  assert.deepEqual(await app.waiting(), [])
  // The run keeps IDs and numbers. No address, draft or answer is in its history.
  const history = JSON.stringify(await app.workflows.getRunHistory('run'))
  assert.match(history, /sendInterviewReply/)
  assert.doesNotMatch(history, /PRIVATE|example\.org|Synthetic/)
  // Nothing more can be decided or edited, and the thread gets no second reply.
  await assert.rejects(app.decide(true, 2), { name: 'ConflictError' })
  assert.deepEqual(await openReplies(app.db, mailbox), [])
})

void test('a decline ends the run with nothing sent', async (t) => {
  const app = await prepared(t, [proposal, sent])
  await app.decide(false, 1)
  assert.deepEqual((await app.settled('run')).output, { outcome: 'declined' })
  assert.deepEqual(app.asked(), ['connector.calendar.read'])
  assert.equal((await app.row()).sendAskedMs, null)
  assert.deepEqual(await app.waiting(), [])
})

void test('a send that the sent mail does not show stays unknown and is never sent again', async (t) => {
  const app = await prepared(t, [proposal, sent, inSentMail(false), sent])
  await app.decide(true, 1)
  assert.deepEqual((await app.settled('run')).output, { outcome: 'uncertain' })
  assert.deepEqual(await app.waiting(), ['uncertain'])
  assert.equal(app.asked().filter((kind) => kind === 'connector.gmail.send').length, 1)

  // A second run for the same reply stops at its first step and asks for nothing.
  await app.start('second')
  assert.equal((await app.settled('second')).status, 'failed')
  assert.equal(app.provider.calls.length, 3)
  assert.equal((await app.row()).outcome, 'uncertain')

  // Only the person settles it, once.
  await app.call('settleInterviewReplySend', { id: app.id, sent: false })
  assert.deepEqual([(await app.row()).outcome, (await app.row()).settledBy], ['notSent', 'person'])
  assert.deepEqual(await app.waiting(), [])
  await assert.rejects(app.call('settleInterviewReplySend', { id: app.id, sent: true }), {
    name: 'ConflictError',
  })
  assert.equal(app.provider.calls.length, 3)
})
