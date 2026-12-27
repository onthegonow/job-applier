import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  inOrder,
  listItems,
  openGates,
  stamp,
  type Sources,
} from '../../src/job-applier/action-items.js'
import { HELD } from '../../src/job-applier/pause.js'
import { appDatabase, lead } from '../lib/fixtures/synthetic.js'

type Job = Sources['jobs'][number]
const job = (id: string, rest: Partial<Job> = {}) =>
  ({
    id,
    status: 'Preparing',
    applied: '',
    requests: [],
    lastAction: '',
    ...rest,
  }) as Job
const request = (token: string, kind: 'fill' | 'capture') => ({
  token,
  kind,
  answerIds: [],
  createdAt: 'now',
})
const person = {
  ...lead,
  connection: 'connected' as const,
  mutuals: null,
  text: 'PRIVATE draft',
  name: 'PRIVATE name',
}
const field = {
  jobId: '3',
  kind: 'text',
  classification: 'professional',
  required: true,
} as const
const assistant = {
  id: 'claude',
  problem: 'signed_out',
  resumeAt: null,
  missing: { browser: true, mail: true },
} as NonNullable<Sources['setup']>['assistants'][number]

const everything = (): Sources => ({
  jobs: [
    job('1', {
      requests: [request('fill-1', 'fill'), request('capture-1', 'capture')],
    }),
    job('2', {
      lastAction: 'Ready to submit – form complete',
      letterPdf: 'failed',
    }),
    job('3', { downloadState: 'blocked' }),
    job('4', {
      applied: '2026-12-01',
      lastAction: 'Page complete – ready for Next.',
    }),
    job('5', { lastAction: 'Page complete – ready for Next.' }),
    job('6', {
      lastAction: 'Ready to submit – form complete',
      hiddenFromTracker: true,
    }),
  ],
  fields: [
    { ...field, fieldId: 'empty' },
    { ...field, fieldId: 'upload', kind: 'file' },
    { ...field, fieldId: 'private', classification: 'sensitive' },
    { ...field, fieldId: 'optional', required: false },
  ],
  boards: {
    '4': {
      leads: [
        { ...person, id: 'in/draft', state: 'draft' },
        { ...person, id: 'in/unsure', state: 'uncertain' },
        { ...person, id: 'in/reply', state: 'replied', reply: 'PRIVATE reply' },
        { ...person, id: 'in/stopped', state: 'blocked' },
        { ...person, id: 'in/sent', state: 'sent' },
      ],
    },
    // Not submitted yet, so its draft waits for nobody.
    '5': { leads: [{ ...person, id: 'in/early', state: 'draft' }] },
  },
  blocked: [
    {
      requestId: 'fill-1',
      jobId: '1',
      kind: 'fill',
      reason: 'interrupted',
      document: null,
    },
    {
      requestId: 'capture-1',
      jobId: '1',
      kind: 'capture',
      reason: 'browser',
      document: null,
    },
    {
      requestId: 'old',
      jobId: '1',
      kind: 'capture',
      reason: 'browser',
      document: null,
    },
    {
      requestId: 'review-1',
      jobId: '2',
      kind: 'review',
      reason: 'review',
      document: 'letter',
    },
  ],
  mail: [{ messageId: 'm1', movesForward: 'yes' }],
  gates: [{ runId: 'run-1', step: '__workflow_approval:PRIVATE reason', jobId: '2' }],
  setup: { next: 'fix', about: 'claude', assistants: [assistant] },
  inbox: { mailbox: 'test@example.org', failed: true },
})
const byKind = (s: Sources) => new Map(listItems(s).map((each) => [each.kind, each]))

void test('each source opens an item with a stable key and a link to the item itself', () => {
  const items = byKind(everything())
  assert.deepEqual(
    [...items.keys()].sort(),
    [
      'answers',
      'approval',
      'assistantFix',
      'browserBlocked',
      'browserTools',
      'downloadBlocked',
      'fillInterrupted',
      'letterPdf',
      'mail',
      'mailCheck',
      'mailTools',
      'nextPage',
      'outreachBlocked',
      'outreachDraft',
      'outreachReply',
      'reviewBlocked',
      'sendUncertain',
      'submit',
    ].sort(),
  )
  assert.equal(listItems(everything()).length, items.size)
  const link = (kind: string) => {
    const { route, jobId, focus, tab, message } = items.get(kind as never)!
    assert.equal(message, 'action__' + kind)
    return [route, jobId, focus, tab]
  }
  assert.deepEqual(link('answers'), ['/app/forms', '3', 'field:empty', null])
  assert.deepEqual(link('sendUncertain'), ['/app/outreach', '4', 'lead:in/unsure', null])
  assert.deepEqual(link('fillInterrupted'), ['/app/forms', '1', 'request:fill-1', null])
  assert.deepEqual(link('reviewBlocked'), ['/app/letters', '2', null, null])
  assert.deepEqual(link('mail'), ['/app', null, 'mail:m1', 'emails'])
  assert.deepEqual(link('approval'), ['/app/workflows', '2', 'run:run-1', null])
  assert.equal(items.get('answers')!.count, 1)
  assert.equal(items.get('nextPage')!.jobId, '5')
  assert.ok(!JSON.stringify([...items.values()]).includes('PRIVATE'))

  // The same saved state gives the same keys. A new revision is a new item.
  const again = byKind(everything())
  for (const [kind, each] of items) assert.equal(again.get(kind)!.key, each.key)
  const resent = everything()
  resent.boards['4'].leads[1].revision = '00000000-0000-4000-8000-000000000002'
  assert.notEqual(byKind(resent).get('sendUncertain')!.key, items.get('sendUncertain')!.key)

  // Each one closes when its saved state changes. A usage limit with an end is only a wait.
  const settled = everything()
  settled.jobs = [job('1'), job('4', { applied: '2026-12-01' })]
  settled.boards = { '4': { leads: [{ ...person, state: 'sent' }] } }
  settled.mail = settled.gates = settled.fields = []
  settled.inbox = { mailbox: 'test@example.org', failed: false }
  settled.setup = {
    next: 'fix',
    about: 'claude',
    assistants: [
      {
        ...assistant,
        problem: 'quota',
        resumeAt: 1,
        missing: { browser: false, mail: false },
      },
    ],
  }
  assert.deepEqual(listItems(settled), [])
})

void test('a run that Pause holds at a gate is not an item, and no input is copied', async () => {
  const run = (id: string, error?: { code: string }) => ({
    id,
    error,
    input: { jobId: '7', text: 'PRIVATE' },
  })
  const steps = [
    { stepName: 'Prepare local application', status: 'succeeded' },
    { stepName: '__workflow_approval:Review', status: 'running' },
  ]
  const runs = {
    listRuns: async () => [run('waiting'), run('held', { code: HELD }), run('sleeping')],
    getRunSteps: async (id: string) => (id === 'sleeping' ? steps.slice(0, 1) : steps),
  } as unknown as Parameters<typeof openGates>[0]
  assert.deepEqual(await openGates(runs), [
    { runId: 'waiting', step: '__workflow_approval:Review', jobId: '7' },
  ])
})

void test('first-seen and acted times are kept once, and the list comes back in order', async (t) => {
  const db = await appDatabase(t)
  const all = listItems(everything())
  const pick = (kind: string) => all.find((each) => each.kind === kind)!
  const [mail, submit, fix, unsure, draft] = [
    'mail',
    'submit',
    'assistantFix',
    'sendUncertain',
    'outreachDraft',
  ].map(pick)
  const times = () =>
    db
      .selectFrom('jobApplierActionTimes')
      .select(['itemKey', 'firstSeenMs', 'actedMs'])
      .orderBy('id')
      .execute()

  await stamp(db, [draft], 1000)
  // Reading again changes nothing, and an older item keeps its age.
  const listed = await stamp(db, [mail, draft, fix, submit, unsure], 2000)
  await stamp(db, [mail, draft, fix, submit, unsure], 3000)
  assert.deepEqual(
    listed.map((each) => [each.kind, each.firstSeen]),
    [
      ['sendUncertain', 2000],
      ['submit', 2000],
      ['assistantFix', 2000],
      ['outreachDraft', 1000],
      ['mail', 2000],
    ],
  )
  // A deadline goes ahead of everything but an unknown outcome, soonest first.
  const due = (deadline: number, key: string) => ({
    ...listed[4],
    deadline,
    key,
  })
  assert.deepEqual(
    inOrder([...listed, due(900, 'late'), due(500, 'soon')]).map((each) => each.key),
    [unsure.key, 'soon', 'late', submit.key, fix.key, draft.key, mail.key],
  )

  // Leaving the list records when. Coming back opens a new row and keeps the old one.
  await stamp(db, [mail], 4000)
  await stamp(db, [mail], 5000)
  assert.equal((await stamp(db, [mail, submit], 6000))[0].firstSeen, 6000)
  const saved = await times()
  assert.equal(saved.length, 6)
  assert.deepEqual(
    saved.filter((row) => row.itemKey === submit.key),
    [
      { itemKey: submit.key, firstSeenMs: 2000, actedMs: 4000 },
      { itemKey: submit.key, firstSeenMs: 6000, actedMs: null },
    ],
  )
  assert.deepEqual(
    saved.filter((row) => row.itemKey === mail.key),
    [{ itemKey: mail.key, firstSeenMs: 2000, actedMs: null }],
  )
  await stamp(db, [], 7000)
  assert.ok((await times()).every((row) => row.actedMs !== null))
})
