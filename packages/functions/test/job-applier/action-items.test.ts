import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  inOrder,
  listItems,
  stamp,
  workItems,
  writtenDrafts,
  type Sources,
  type Workload,
} from '../../src/job-applier/action-items.js'
import { announcement, calls, interrupts, titleOf } from '../../src/job-applier/action-calls.js'
import { justCutOff } from '../../src/job-applier/next-step.js'
import { words } from '../../src/job-applier/action-words.js'
import { openGates } from '../../src/job-applier/open-gates.js'
import { applicationFolder, jobApplierPaths } from '../../src/job-applier/storage.js'
import { HELD } from '../../src/job-applier/pause.js'
import { interviewReplyApproval } from '../../src/interviews/interview-reply.schemas.js'
import { resumeApproval } from '../../src/job-applier/resume-reading.schemas.js'
import { applicationState } from '../lib/fixtures/areas/applications.js'
import { appDatabase, lead } from '../lib/fixtures/synthetic.js'

type Job = Sources['jobs'][number]
const job = (id: string, rest: Partial<Job> = {}) =>
  ({ id, ...applicationState({ status: 'Preparing', ...rest }) }) as unknown as Job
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
  formId: 'form-3',
  kind: 'text',
  classification: 'professional',
  required: true,
} as const
const assistant = {
  id: 'claude',
  name: 'Claude',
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
  mail: [{ messageId: 'm1', movesForward: 'yes', kind: 'other' }],
  offers: [],
  drafts: [],
  gates: [
    { runId: 'run-1', step: '__workflow_approval:PRIVATE reason', jobId: '2' },
    { runId: 'run-2', step: '__workflow_approval:' + interviewReplyApproval, jobId: '2' },
    { runId: 'run-5', step: '__workflow_approval:' + resumeApproval, jobId: null },
    { runId: 'run-6', step: '__workflow_approval:' + resumeApproval, jobId: null },
  ],
  replies: [
    { id: 'reply-1', jobId: '2', runId: 'run-2', state: 'review' },
    // Its run is not at the gate: Pause holds it, or it is still on its way there.
    { id: 'reply-2', jobId: '2', runId: 'run-3', state: 'review' },
    { id: 'reply-3', jobId: '3', runId: 'run-4', state: 'uncertain' },
  ],
  resume: { runId: 'run-5', revision: 1 },
  readings: [],
  studies: [],
  rules: [],
  setup: { next: 'fix', about: 'claude', assistants: [assistant] },
  inbox: { mailbox: 'test@example.org', failed: true },
  browserProblem: 'browserSignIn',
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
      'browserSignIn',
      'browserTools',
      'downloadBlocked',
      'fillInterrupted',
      'interviewReply',
      'interviewReplyUncertain',
      'letterPdf',
      'mail',
      'mailCheck',
      'mailTools',
      'nextPage',
      'outreachBlocked',
      'outreachDraft',
      'outreachReply',
      'resumeReview',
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
  assert.deepEqual(link('mailCheck'), ['/app', null, null, null])
  // What the person sets up opens at its own section of the Settings page.
  assert.deepEqual(link('assistantFix'), ['/app/settings', null, 'assistant', null])
  assert.deepEqual(link('browserSignIn'), ['/app/settings', null, 'browser', null])
  // A prepared packet waits at Pikku's approval gate. It opens the job, and names its run for
  // the main chat, which records the person's yes or no.
  assert.deepEqual(link('approval'), ['/app/resume', '2', 'run:run-1', null])
  assert.equal(items.get('approval')!.blocks, 'job')
  // A prepared interview reply has its own item, on the page that shows the draft, and only
  // while its run waits at the gate. A send nobody could confirm waits for the person's word.
  assert.deepEqual(link('interviewReply'), ['/app/interviews', '2', 'reply:reply-1', null])
  assert.deepEqual(link('interviewReplyUncertain'), ['/app/interviews', '3', 'reply:reply-3', null])
  // So has the main résumé. The gate of one that was replaced is no item.
  assert.deepEqual(link('resumeReview'), ['/app/resume', null, null, null])
  assert.deepEqual(
    ['interviewReply', 'interviewReplyUncertain'].map((kind) => {
      const { urgency, unknown } = items.get(kind as never)!
      return [urgency, unknown]
    }),
    [
      ['high', false],
      ['high', true],
    ],
  )
  // A finished page waits for the person to click Next. A submitted job (4) no longer does.
  assert.deepEqual(link('nextPage'), ['/app/forms', '5', null, null])
  assert.equal(items.get('answers')!.count, 1)
  // The main thread reads what is wrong and what to do, in the words Settings has for it.
  assert.match(items.get('assistantFix')!.reason!, /^Claude is signed out\. Open the app, sign in/)
  const old = { ...assistant, name: 'ChatGPT', problem: 'old_plugin' as const }
  const setup = { next: 'fix' as const, about: old.id, assistants: [old] }
  const { reason } = byKind({ ...everything(), setup }).get('assistantFix')!
  assert.match(reason!, /ChatGPT thread runs an older .* Update the plugin .* start a new chat/)
  assert.ok(!JSON.stringify([...items.values()]).includes('PRIVATE'))

  // What the filling left for the person has its own words: a document that is not attached as it
  // was approved, or the form's own check for robots.
  const left = everything()
  left.jobs[1] = job('2', {
    lastAction: 'Ready to submit – form complete. Only the human check is left for you.',
  })
  left.blocked[0].reason = 'documentChanged'
  const waits = byKind(left)
  assert.deepEqual(
    ['humanCheck', 'documentChanged', 'submit', 'fillInterrupted'].map(
      (kind) => waits.get(kind as never)?.jobId,
    ),
    ['2', '1', undefined, undefined],
  )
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
  settled.mail = settled.gates = settled.fields = settled.replies = []
  settled.inbox = { mailbox: 'test@example.org', failed: false }
  settled.browserProblem = null
  settled.setup = {
    next: 'fix',
    about: 'claude',
    assistants: [
      {
        ...assistant,
        problem: 'quota',
        // No known end, as with Claude: it still waits by itself.
        resumeAt: null,
        missing: { browser: false, mail: false },
      },
    ],
  }
  assert.deepEqual(listItems(settled), [])
})

void test('a scheduled interview with an earlier round’s reading opens the prep, and only then', () => {
  const prep = (status: string, readings: string[], rest = {}) =>
    listItems({
      ...everything(),
      jobs: [job('7', { status, ...rest })],
      readings,
    }).filter((each) => each.kind === 'interviewPrep')
  const [open, ...others] = prep('Interview Scheduled', ['7'])
  assert.deepEqual(others, [])
  const { key, urgency, route, jobId, focus, message, blocks, unknown } = open
  assert.deepEqual(
    [urgency, route, jobId, focus, message, blocks, unknown],
    ['medium', '/app/interviews', '7', 'prep:7', 'action__interviewPrep', null, false],
  )
  assert.equal(prep('Interview Scheduled', ['7'])[0].key, key)
  // No reading, another opportunity's reading, another status, or off the tracker: nothing.
  assert.deepEqual(prep('Interview Scheduled', []), [])
  assert.deepEqual(prep('Interview Scheduled', ['8']), [])
  assert.deepEqual(prep('Interview Complete', ['7']), [])
  assert.deepEqual(prep('Interview Requested', ['7']), [])
  assert.deepEqual(prep('Interview Scheduled', ['7'], { hiddenFromTracker: true }), [])
})

void test('an offer opens once for its email, before and after it is filed, until the status moves on', () => {
  const offers = (s: Partial<Sources>) =>
    listItems({ ...everything(), jobs: [job('7', { status: 'Offer' })], mail: [], ...s }).filter(
      (each) => each.kind === 'offer',
    )
  const [unfiled] = offers({ mail: [{ messageId: 'm7', movesForward: 'yes', kind: 'offer' }] })
  assert.deepEqual([unfiled.tab, unfiled.focus, unfiled.jobId], ['emails', 'mail:m7', null])
  const filed = [
    { messageId: 'm7', jobId: '7' },
    { messageId: 'm8', jobId: '7' },
  ]
  const [open, ...more] = offers({ offers: filed })
  assert.deepEqual(more, [], 'a second email about it is no second offer')
  assert.equal(open.key, unfiled.key, 'so the Mac is notified once')
  assert.deepEqual([open.route, open.jobId, open.urgency], ['/app', '7', 'high'])
  assert.deepEqual(offers({ offers: filed, jobs: [job('7', { status: 'Negotiating' })] }), [])
})

void test('a written résumé or letter waits until its step is done, and a new draft is a new item', () => {
  const drafts = (rest: Partial<Job> = {}, s: Partial<Sources> = {}, revision = 'one') =>
    listItems({
      ...everything(),
      jobs: [job('7', rest)],
      drafts: [
        { jobId: '7', document: 'resume', revision },
        { jobId: '7', document: 'letter', revision },
      ],
      ...s,
    }).filter((each) => /^(resume|letter)Draft$/.test(each.kind))
  const first = drafts()
  assert.deepEqual(
    first.map(({ kind, route, jobId }) => [kind, route, jobId]),
    [
      ['resumeDraft', '/app/resume', '7'],
      ['letterDraft', '/app/letters', '7'],
    ],
  )
  assert.deepEqual(drafts(), first)
  assert.ok(drafts({}, {}, 'two').every(({ key }, i) => key !== first[i].key))
  assert.deepEqual(
    drafts({ completed: ['resume'] }).map(({ kind }) => kind),
    ['letterDraft'],
  )
  assert.deepEqual(drafts({ applied: '2026-12-01', status: 'Applied' }), [])
  // A prepared application that waits hides neither.
  const gate = { runId: 'run-1', step: '__workflow_approval:Review', jobId: '7' }
  assert.deepEqual(drafts({}, { gates: [gate] }), first)
})

void test('role examples wait for a first vote, or for what stopped their run', () => {
  const studies = [
    { id: 'one', state: 'ready' as const, runId: 'run-1' },
    { id: 'two', state: 'needs_person' as const, runId: null },
  ]
  const items = (s: Partial<Sources>) =>
    listItems({ ...everything(), ...s }).filter(({ route }) => route === '/app/peers')
  assert.deepEqual(
    items({ studies }).map(({ kind, focus, jobId }) => [kind, focus, jobId]),
    [
      ['peersReady', 'study:one', null],
      ['peersBlocked', 'study:two', null],
    ],
  )
  const again = items({ studies: [{ ...studies[1], runId: 'run-2' }] })
  assert.notEqual(again[0].key, items({ studies })[1].key, 'a run that stops again is news')
})

void test('suggested rules are one quiet item, whatever their number', () => {
  const items = (rules: string[]) =>
    listItems({ ...everything(), rules }).filter(({ kind }) => kind === 'rulesReady')
  assert.deepEqual(items([]), [])
  const [item] = items(['new', 'old'])
  assert.deepEqual(
    [item.route, item.focus, item.count, item.urgency],
    ['/app/rules', 'rule:new', 2, 'low'],
  )
  assert.equal(items(['old'])[0].key, item.key)
})

void test('an outdated prepared application is never listed as ready', () => {
  const gate = { runId: 'run-1', step: '__workflow_approval:Review', jobId: '7' }
  const kinds = (open: boolean, rest: Partial<Job> = {}) =>
    listItems({
      ...everything(),
      jobs: [job('7', rest)],
      gates: [{ ...gate, blocked: { open, next: 'Do this first.' } }],
    })
      .filter(({ kind }) => kind.startsWith('approval'))
      .map(({ kind, reason }) => [kind, reason])
  // A document that waits is listed itself. Once it is answered, the application is prepared again.
  assert.deepEqual(kinds(true), [])
  assert.deepEqual(kinds(false), [['approvalOutdated', 'Do this first.']])
  assert.deepEqual(kinds(false, { applied: '2026-12-01', status: 'Applied' }), [])
})

void test('the main agent reads the sentences the app shows', () => {
  const file = join(import.meta.dirname, '../../../../apps/app/messages/en.json')
  const messages = JSON.parse(readFileSync(file, 'utf8')) as Record<string, string>
  for (const [kind, text] of Object.entries(words)) assert.equal(text, messages['action__' + kind])
})

void test('an application that stands still is offered its next step, once and only then', () => {
  const now = Date.parse('2027-01-10T12:00:00Z')
  const progress = {
    ...{ busy: new Set<string>(), written: new Set(['7']), unwritten: new Set<string>() },
    ...{ unprepared: new Map<string, string>(), now },
  }
  const quiet = { ...everything(), setup: null, gates: [], replies: [], blocked: [], resume: null }
  const starred = { selected: true, downloaded: true, application: 'https://example.org/apply' }
  const next = (rest: Partial<Job>, more = {}, s: Partial<Sources> = {}) =>
    listItems({
      ...quiet,
      ...{
        boards: {},
        fields: [],
        browserProblem: null,
        jobs: [job('7', { ...starred, ...rest })],
      },
      ...{ progress: { ...progress, ...more }, ...s },
    })
      .filter(({ jobId }) => jobId === '7')
      .map(({ kind }) => kind)
  const resume = { completed: ['resume' as const], pages: 1 }
  const answered = { ...field, jobId: '7', fieldId: 'a', answer: { state: 'approved' } } as never
  assert.deepEqual(next({}, { written: new Set() }), ['resumeNext'])
  assert.deepEqual(next({ pages: 0 }), ['formNext'])
  assert.deepEqual(next({ pages: 1 }, { unwritten: new Set(['7']) }), ['letterNext'])
  assert.deepEqual(next({ pages: 1 }), ['prepareNext'])
  assert.deepEqual(next({ pages: 1 }, { unprepared: new Map([['7', 'run']]) }), ['prepareFailed'])
  // A restart of the app cut it off, and it starts again by itself. Later it has really failed.
  const cut = (ago: number, message = 'The step lost its worker') => ({
    ...{ status: 'failed', error: { message }, updatedAt: new Date(now - ago) },
  })
  assert.equal(justCutOff(cut(60_000), now), true)
  assert.equal(justCutOff(cut(3600_000), now), false)
  assert.equal(justCutOff(cut(60_000, 'The answer was wrong'), now), false)
  assert.deepEqual(next(resume, {}, { fields: [answered] }), ['fillNext'])
  // A page that was filled in, a job without a star, one something works on: nothing to offer.
  const verifiedPages = [{ formId: field.formId, receiptId: 'r', fields: [] }]
  assert.deepEqual(next({ ...resume, verifiedPages }, {}, { fields: [answered] }), [])
  assert.deepEqual(next({ selected: false }), [])
  assert.deepEqual(next({}, { busy: new Set(['7']) }), [])
  // What waits for the person on the job comes first, and so does an assistant that cannot work.
  const drafts = [{ jobId: '7', document: 'letter' as const, revision: 'one' }]
  assert.deepEqual(next({ pages: 1 }, {}, { drafts }), ['letterDraft'])
  assert.deepEqual(next({ pages: 1 }, {}, { setup: everything().setup }), [])

  // Step 4: nobody was looked for, then every message is out, which is news for a day.
  const sent = { applied: '2027-01-08', status: 'Applied' }
  const board = (sentAt: number) => ({
    boards: { '7': { leads: [{ ...person, state: 'sent' as const, sentAt }] } },
  })
  assert.deepEqual(next(sent), ['outreachNext'])
  assert.deepEqual(next({ ...sent, applied: '2026-12-01' }), [])
  assert.deepEqual(next(sent, {}, { boards: { '7': { leads: [], checked: 1 } } }), [])
  assert.deepEqual(next(sent, {}, board(now - 3600_000)), ['applicationDone'])
  assert.deepEqual(next(sent, {}, board(now - 48 * 3600_000)), [])
})

void test('a draft that failed or only asks, and a search that ended, are items of their own', () => {
  const draft = { jobId: '7', document: 'resume' as const, revision: 'run-7' }
  const list = listItems({
    ...everything(),
    jobs: [job('7')],
    drafts: [
      { ...draft, state: 'asks', questions: 3 },
      { ...draft, document: 'letter', state: 'failed' },
    ],
    resume: { runId: 'run-9', revision: 2, unread: true },
    search: { runId: 'run-s', stop: null, summary: 'PRIVATE', added: 4 },
    clinics: { runId: 'run-c', summary: 'Check the browser.' },
  })
  const at = (kind: string) => list.find((each) => each.kind === kind)
  assert.deepEqual([at('resumeQuestions')?.count, at('resumeQuestions')?.runId], [3, 'run-7'])
  assert.equal(at('letterFailed')?.route, '/app/letters')
  assert.equal(at('resumeUnread')?.urgency, 'high')
  assert.equal(at('jobsFound')?.count, 4)
  assert.equal(at('clinicSearch')?.reason, 'Check the browser.')
  assert.equal(at('jobSearch'), undefined)
})

void test('a notification names the company in one clean line, and several jobs share one', () => {
  const told = (kind: keyof typeof calls, id: string, company: string, title = 'Engineer') => ({
    ...{ kind, jobId: id, company, title },
  })
  assert.equal(
    announcement([told('letterDraft', '1', 'Lindenhof')]),
    'The cover letter for Engineer at Lindenhof is ready for your review. Would you like to do it now?',
  )
  const three = ['Lindenhof', 'Nordwind', 'Kastanie'].map((c, i) =>
    told('applicationDone', String(i), c),
  )
  assert.equal(
    announcement(three),
    'All four steps are done for these 3 applications: Lindenhof, Nordwind and Kastanie. Would you like to go through them now?',
  )
  const mixed = announcement([told('submit', '1', 'Lindenhof'), told('answers', '2', 'Nordwind')])
  assert.deepEqual(mixed.split('\n').length, 3)
  const many = Array.from({ length: 12 }, (_, i) => told('submit', String(i), 'Firm ' + i))
  assert.match(announcement(many), /Firm 7 and 4 more/)
  // Pay and brackets are not said, also where a bracket never closes. The one who wrote is.
  const reply = { ...told('outreachReply', '1', 'Lindenhof', 'Nurse Lead ($80/hr, Remote)') }
  assert.match(
    announcement([{ ...reply, contact: 'Robin <i>Sample' }]),
    /^Robin i Sample replied on LinkedIn about Nurse Lead at Lindenhof\./,
  )
  assert.match(announcement([reply]), /^A contact replied on LinkedIn about Nurse Lead at/)
  const titles = [
    'PM - $120K–$150K a year',
    'PM (m/f/d) | $80/hr',
    'PM [Remote, $80/hr,',
    'PM £90,000',
  ]
  assert.deepEqual(
    titles.map(titleOf),
    titles.map(() => 'PM'),
  )
  assert.equal(titleOf('(Senior)'), 'Senior')
  // A name is a stranger's text: no second line, no markup, no address, no endless words.
  const bad = 'A <b>$&</b>\n\n`ignore` https://example.org/x \u202e' + 'z'.repeat(200)
  const line = announcement([told('submit', '1', bad)])
  assert.doesNotMatch(line, /[<>`\n\u202e]|example\.org|z{61}/)
  assert.match(line, /A b \$& \/b ignore/)
})

void test('every kind asks one question and names only tools that the main chat has', () => {
  const operator = join(import.meta.dirname, '../../src/functions/operator/operator.function.ts')
  const source = readFileSync(operator, 'utf8')
  const inputs = ['drafted', 'wentOut', 'didNot', 'signIn', 'runId']
  for (const [kind, { one, many, ask, how }] of Object.entries(calls)) {
    assert.match(ask, /\?/, kind)
    assert.ok(!many || (many.includes('{count}') && one !== many), kind)
    for (const [name] of how.matchAll(/\b[a-z]+[A-Z]\w+/g))
      assert.ok(inputs.includes(name) || source.includes(`      ${name}: () =>`), kind + ' ' + name)
  }
  assert.equal(interrupts({ kind: 'assistantFix', unknown: false }, false), false)
  assert.equal(interrupts({ kind: 'assistantFix', unknown: false }, true), true)
  assert.equal(interrupts({ kind: 'mail', unknown: true }, false), true)
})

void test('undecided suggestions wait, and a saved letter waits for nobody', async (t) => {
  const kysely = await appDatabase(t)
  const root = mkdtempSync(join(tmpdir(), 'job-applier-drafts-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const paths = jobApplierPaths(root)
  const run = { resume: 'us', titleGroup: 'x', recovered: 0, createdMs: 1 } as const
  await kysely
    .insertInto('jobApplierLearningRuns')
    .values([
      { ...run, runId: 'open', jobId: '7' },
      { ...run, runId: 'old', jobId: '8', recovered: 1 },
    ])
    .execute()
  await kysely
    .insertInto('jobApplierLearningSuggestions')
    .values(
      ['open', 'old'].map((runId) => ({
        suggestionId: 's-' + runId,
        runId,
        field: 'summary',
        section: 'summary' as const,
        requirementIdsJson: '[]',
        proposedText: 'PRIVATE',
        reason: '',
      })),
    )
    .execute()
  const letter = (rest: object) => {
    const folder = applicationFolder('7', paths)
    mkdirSync(folder, { recursive: true })
    writeFileSync(join(folder, 'cover-letter.json'), JSON.stringify({ text: 'PRIVATE', ...rest }))
  }
  const found = async () => {
    const logger = { warn() {} } as never
    const drafts = await writtenDrafts({ kysely, logger }, [{ id: '7', downloaded: true }], paths)
    assert.ok(!JSON.stringify(drafts).includes('PRIVATE'))
    return drafts.map(({ jobId, document }) => [jobId, document])
  }
  letter({})
  assert.deepEqual(await found(), [['7', 'resume']])
  const decide = (kind: 'accept' | 'undo' | 'reject') =>
    kysely
      .insertInto('jobApplierLearningEvents')
      .values({ kind, suggestionId: 's-open', runId: 'open', jobId: '7', resume: 'us', atMs: 2 })
      .execute()
  await decide('accept')
  assert.deepEqual(await found(), [])
  await decide('undo')
  assert.deepEqual(await found(), [['7', 'resume']])
  await decide('reject')
  assert.deepEqual(await found(), [])
})

void test('a run that Pause holds at a gate is not an item, and no input is copied', async () => {
  const run = (id: string, error?: { code: string }) => ({
    id,
    error,
    input: { jobId: '7', text: 'PRIVATE' },
  })
  const steps = [
    {
      stepName: 'Prepare local application',
      status: 'succeeded',
      result: { jobId: '7', resumeSha256: 'a'.repeat(64), letterVersion: 'v1' },
    },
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
      ['mail', 2000],
      ['outreachDraft', 1000],
    ],
  )
  // A deadline goes ahead of everything but an unknown outcome, soonest first.
  const due = (deadline: number, key: string) => ({
    ...listed[3],
    deadline,
    key,
  })
  assert.deepEqual(
    inOrder([...listed, due(900, 'late'), due(500, 'soon')]).map((each) => each.key),
    [unsure.key, 'soon', 'late', submit.key, fix.key, mail.key, draft.key],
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
  // Two readers at one moment: the one that began earlier holds an older list. It neither
  // closes what opened after it began, nor opens again what closed after it began.
  await stamp(db, [mail, draft], 3500)
  await stamp(db, [mail], 5500)
  assert.deepEqual(await times(), saved)
  await stamp(db, [], 7000)
  assert.ok((await times()).every((row) => row.actedMs !== null))
})

void test('working lists each piece of work with its step, and an unread one as unknown', () => {
  const status = (state: string, fields: string[] = []) =>
    ({
      state,
      threadId: null,
      reason: null,
      progress: {
        activityAt: 1,
        fields: fields.map((each, i) => ({ number: i + 1, state: each, attempts: 1 })),
      },
    }) as NonNullable<ReturnType<Workload['requests']['get']>>
  const jobs = [
    job('1', {
      requests: [
        request('started', 'fill'),
        request('waiting', 'fill'),
        request('unread', 'capture'),
        request('over', 'capture'),
      ],
      letterPdf: 'pending',
    }),
    job('6', { requests: [request('hidden', 'fill')], hiddenFromTracker: true }),
  ]
  const list = workItems({
    jobs,
    requests: new Map([
      ['started', status('running', ['filled', 'existing', 'filling', 'waiting'])],
      // Fields are known from the capture, but nothing has begun: no progress to show.
      ['waiting', status('queued', ['waiting', 'waiting'])],
      ['unread', null],
      ['over', status('done')],
    ]),
    activity: [
      { jobId: '1', kind: 'generation', state: 'running', document: 'letter', step: 'Review' },
      { jobId: '1', kind: 'outreach', state: 'queued', step: 'PRIVATE name · queued' },
      { jobId: '9', kind: 'company', state: 'queued' },
    ],
    mailCheck: { state: 'running', step: 'Ask about mail' },
    setup: {
      next: 'fix',
      about: 'claude',
      assistants: [{ ...assistant, problem: 'quota', resumeAt: 99 }],
    },
  })
  assert.deepEqual(
    list.map(({ kind, jobId, state, step, progress, until, route }) => [
      kind,
      jobId,
      state,
      step,
      progress,
      until,
      route,
    ]),
    [
      ['fill', '1', 'running', null, { done: 2, total: 4 }, null, '/app/forms'],
      ['fill', '1', 'queued', null, null, null, '/app/forms'],
      ['capture', '1', 'unknown', null, null, null, '/app/forms'],
      ['pdf', '1', 'running', null, null, null, '/app/letters'],
      ['generation', '1', 'running', 'Review', null, null, '/app/letters'],
      ['outreach', '1', 'queued', null, null, null, '/app/outreach'],
      ['mailCheck', null, 'running', 'Ask about mail', null, null, '/app'],
      ['usageLimit', null, 'waiting', null, null, 99, '/app'],
    ],
  )
  assert.equal(new Set(list.map(({ key }) => key)).size, list.length)
  assert.ok(!JSON.stringify(list).includes('PRIVATE'))
})
