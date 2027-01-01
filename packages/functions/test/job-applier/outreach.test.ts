import test, { type TestContext } from 'node:test'
import { z } from 'zod'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createBunSqliteKysely } from '@pikku/kysely-bun-sqlite'
import { createCoercionPlugin } from '@pikku/kysely'
import { coercionMap } from '#job-db/coercion.gen.js'
import type { DB } from '#job-db/schema.gen.js'
import { publishReplies } from '../../src/job-applier/inbox.js'
import { localSheetStore } from '../../src/job-applier/local-sheet-store.js'
import {
  change,
  importQueue,
  jobs,
  loadBoard,
  merge,
  outreach,
  queue,
  routeOutreach,
  saveBoard,
  saveCaps,
  sendsToday,
  stopAt,
  addLead,
  type Board,
} from '../../src/job-applier/outreach.js'
import {
  approvalsSettled,
  chooseMessages,
  checkRecipients,
  dueReplyChecks,
  monitoringDue,
  replyChecks,
  reserveBrowser,
  settleRun,
} from '../../src/job-applier/outreach-run.js'
import { saveCheck, startCheck, takeInByHand } from '../../src/job-applier/outreach-check.js'
import {
  askCompanies,
  companiesDue,
  saveCompanies,
} from '../../src/job-applier/outreach-companies.js'
import { postedFor, saveWhoHires } from '../../src/employers/posted-for.js'
import {
  jobsToRead,
  saveWhoHiresRead,
  whoHiresPrompt,
} from '../../src/employers/read-posted-for.js'
import {
  draftAnswer,
  draftContext,
  draftPrompt,
  draftsFrom,
  saveDraft,
  startDraft,
} from '../../src/job-applier/outreach-draft.js'
import { writeTargets } from '../../src/job-applier/search-targets.js'
import {
  approvedTable,
  hasUnsorted,
  messageRows,
  reuse,
  saveSorted,
  sortPrompt,
  takeInSent,
} from '../../src/learning/approved-messages.js'
import { setProviderForTests } from '../../src/providers/registry.js'
import { storedTask } from '../../src/providers/stored-task.js'
import { taskQueue } from '../../src/providers/task-queue.js'
import { readChecks } from '../../src/refresh/checks.js'
import { saveSettings } from '../../src/refresh/settings.js'
import { syntheticDatabase, syntheticFiles } from '../lib/fixtures/synthetic.js'
const profile = 'https://www.linkedin.com/in/example/'
const lead = {
  id: profile,
  name: 'Alex',
  role: 'Product',
  mutuals: null,
  connection: 'none' as const,
  text: 'Hello',
}
const result = { account: 'https://www.linkedin.com/in/operator/', leads: [lead] }
function setup() {
  const b: Board = { leads: [] }
  merge(b, result)
  const l = b.leads[0]
  // A search brings no text. The draft comes afterwards, here as the person's own.
  l.text = lead.text
  const approve = (duplicate = false) =>
    change(
      b,
      { action: 'approve', jobId: '1', id: l.id, revision: l.revision, text: l.text },
      true,
      duplicate,
    )
  return { b, l, approve }
}
void test('Repeat discovery preserves edits and revokes queued approval when recipient details change', () => {
  const { b, l, approve } = setup()
  change(b, { jobId: '1', id: l.id, revision: l.revision, action: 'edit', text: 'My draft' }, true)
  approve()
  merge(b, { ...result, leads: [{ ...lead, role: 'Director' }] })
  assert.equal(b.leads.length, 1)
  assert.equal(l.text, 'My draft')
  assert.equal(l.state, 'draft')
  assert.throws(() => merge(b, { ...result, account: profile }))
})
void test('Approval is revision-specific', () => {
  const { b, l, approve } = setup()
  assert.throws(() => approve(true))
  const rev = l.revision
  approve()
  assert.throws(() =>
    change(b, { action: 'edit', jobId: '1', id: l.id, revision: rev, text: 'stale' }, true),
  )
  change(b, { jobId: '1', action: 'cancel', id: l.id, revision: l.revision }, true)
  assert.equal(l.state, 'draft')
  approve()
  change(b, { jobId: '1', action: 'edit', id: l.id, revision: l.revision, text: 'Updated' }, true)
  assert.equal(l.state, 'draft')
})
void test('Only the person settles an unknown delivery, once, and acceptance is not a reply', () => {
  const { b, l, approve } = setup()
  const answer = (action: 'wentOut' | 'didNot') =>
    change(b, { jobId: '1', action, id: l.id, revision: l.revision }, false)
  l.state = 'uncertain'
  assert.throws(approve)
  // "It did not" gives the draft back. It goes out again only after a new approval.
  answer('didNot')
  assert.equal(l.state, 'draft')
  assert.throws(() => answer('wentOut'), /Already processed/)
  approve()
  Object.assign(l, { state: 'uncertain', claimedAt: 5 })
  answer('wentOut')
  assert.deepEqual(
    [l.state, l.sentAt, l.sentAtApproximate, l.connection],
    ['sent', 5, true, 'pending'],
  )
  assert.throws(() => answer('didNot'), /Already processed/)
  assert.throws(approve)
  const connected = { ...lead, connection: 'connected' as const }
  merge(b, { ...result, leads: [connected] })
  assert.equal(l.state, 'sent')
  merge(b, { ...result, leads: [{ ...connected, reply: 'Thanks' }] })
  assert.equal(l.state, 'replied')
  assert.throws(approve)
})
void test('Block oversized notes, pending invitations, placeholders and missing submission', () => {
  const { b, l, approve } = setup()
  assert.throws(() =>
    change(
      b,
      { jobId: '1', action: 'approve', id: l.id, revision: l.revision, text: l.text },
      false,
    ),
  )
  for (const text of ['', '[[name]]', 'a'.repeat(301)]) {
    l.text = text
    assert.throws(approve)
  }
  l.text = 'Hello'
  l.connection = 'pending'
  assert.throws(approve)
  l.connection = 'none'
  l.text = 'a'.repeat(300)
  approve()
  assert.equal(l.state, 'queued')
})
void test('mutuals stay linked by profile through partial checks and explicit removal', () => {
  const { b, l } = setup()
  const person = { id: 'https://www.linkedin.com/in/mutual/', name: 'Morgan', photo: 'cached' }
  const update = (mutuals: number | null, mutualProfiles?: (typeof person)[]) =>
    merge(b, { ...result, leads: [{ ...lead, mutuals, mutualProfiles }] })
  // A photo stays with its person. What an assistant sends is stored elsewhere first.
  l.mutualProfiles = [person]
  update(1, [person, person, { ...person, id: lead.id }])
  update(null)
  assert.deepEqual(l.mutualProfiles, [person])
  assert.equal(l.mutuals, 1)
  update(0, [])
  assert.deepEqual(l.mutualProfiles, [])
})
void test('Non-connections only release text inside Add a note, never chat', () => {
  const { l, approve } = setup()
  approve()
  const claim = {
    action: 'claim',
    relationship: 'second',
    entry: 'more-connect',
    surface: 'invitation-note',
  } as const
  assert.deepEqual(routeOutreach(l, { ...claim, entry: 'first-degree-chat' }), { stop: true })
  for (const relationship of ['first', 'second', 'third', 'unknown', 'pending'] as const) {
    assert.deepEqual(routeOutreach(l, { ...claim, relationship, surface: 'direct-chat' }), {
      stop: true,
    })
  }
  for (const relationship of ['first', 'pending', 'unknown'] as const)
    assert.deepEqual(routeOutreach(l, { ...claim, relationship }), { stop: true })
  const response = routeOutreach(l, claim)
  assert.equal(response.text, l.text)
  assert.equal(response.sendAllowed, false)
  assert.equal(
    routeOutreach(l, { ...claim, action: 'verify', observedText: l.text }).sendAllowed,
    true,
  )
  assert.deepEqual(routeOutreach(l, claim), { stop: true })
  assert.deepEqual(routeOutreach(l, { ...claim, action: 'sent', surface: 'sent-chat' }), {
    stop: true,
  })
  assert.equal(
    routeOutreach(l, { ...claim, action: 'sent', surface: 'pending-invitation' }).saved,
    true,
  )
  assert.equal(l.connection, 'pending')
  assert.throws(approve)
})
void test('Only a verified first degree chat can use a direct message approval', () => {
  const { l, approve } = setup()
  l.connection = 'connected'
  approve()
  const claim = {
    action: 'claim',
    relationship: 'first',
    entry: 'first-degree-chat',
    surface: 'direct-chat',
  } as const
  for (const relationship of ['second', 'third', 'unknown', 'pending'] as const)
    assert.deepEqual(routeOutreach(l, { ...claim, relationship }), { stop: true })
  assert.deepEqual(routeOutreach(l, { ...claim, surface: 'invitation-note' }), { stop: true })
  const response = routeOutreach(l, claim)
  assert.equal(response.text, l.text)
  assert.equal(response.sendAllowed, false)
  assert.equal(
    routeOutreach(l, { ...claim, action: 'verify', observedText: l.text }).sendAllowed,
    true,
  )
  assert.equal(routeOutreach(l, { ...claim, action: 'sent', surface: 'sent-chat' }).saved, true)
  assert.equal(l.invite, false)
})

void test('Require full exact note readback including offscreen paragraphs before sending', () => {
  const text = '  Hi Alex,  ' + '\n\n' + 'Long body. '.repeat(16) + '\n\nLast line. '
  const claim = {
    action: 'claim',
    relationship: 'third',
    entry: 'more-connect',
    surface: 'invitation-note',
  } as const
  const sent = { ...claim, action: 'sent', surface: 'pending-invitation' } as const
  for (const observedText of [
    undefined,
    text.trim(),
    text.replaceAll('\n\n', '\n'),
    text.slice(0, 120),
    text.replace('  Hi', 'Hi'),
    text + ' ',
    text,
  ]) {
    const { b, l, approve } = setup()
    change(b, { action: 'edit', jobId: '1', id: l.id, revision: l.revision, text }, true)
    approve()
    assert.equal(routeOutreach(l, claim).text, text)
    assert.deepEqual(routeOutreach(l, sent), { stop: true })
    const verify = { ...claim, action: 'verify', observedText } as const
    assert.equal(routeOutreach(l, verify).sendAllowed, observedText === text)
    assert.deepEqual(routeOutreach(l, verify), { stop: true })
    assert.equal(!!routeOutreach(l, sent).saved, observedText === text)
  }
})

// Storage, on a real migrated database.
const jobA = '42'
const jobB = '43'
const other = 'https://www.linkedin.com/in/other/'
const saved = (state: string, id = profile, more: object = {}) => ({
  ...lead,
  id,
  state,
  revision: crypto.randomUUID(),
  ...more,
})
async function store(t: TestContext, boards?: object, deadline = 1) {
  const root = mkdtempSync(join(tmpdir(), 'job-applier-outreach-'))
  syntheticFiles(root)
  const file = join(root, 'local/outreach/queue.json')
  mkdirSync(join(root, 'local/outreach'), { recursive: true })
  if (boards) writeFileSync(file, JSON.stringify({ boards, deadline }))
  else rmSync(file)
  const path = join(root, 'data/pikku.db')
  const raw = await syntheticDatabase(path, root)
  raw.exec(
    `update job_applier_applications set data_json=json_set(data_json,'$.applied','2026-01-01','$.status','Applied')`,
  )
  const original = process.env.JOB_APPLIER_ROOT
  process.env.JOB_APPLIER_ROOT = root
  const open = () =>
    createBunSqliteKysely<DB>({
      filename: path,
      plugins: [createCoercionPlugin({ map: coercionMap })],
    })
  const db = open()
  t.after(async () => {
    raw.close()
    await db.destroy()
    if (original === undefined) delete process.env.JOB_APPLIER_ROOT
    else process.env.JOB_APPLIER_ROOT = original
    rmSync(root, { recursive: true, force: true })
  })
  return { db, raw, file, services: { kysely: db, catalogSheets: localSheetStore(db) } }
}
const account = result.account
const runs = (...running: string[]) => ({
  getRun: async (id: string) => ({ status: running.includes(id) ? 'running' : 'failed' }) as never,
})
const states = async (db: Parameters<typeof queue>[0]) =>
  Object.fromEntries(
    Object.entries((await queue(db)).boards).map(([id, b]) => [id, b.leads.map((l) => l.state)]),
  )

void test('Every saved lead is imported once and the old file is left alone', async (t) => {
  const kinds = ['draft', 'queued', 'sent', 'replied', 'uncertain', 'blocked', 'sending']
  const full = {
    mutuals: 2,
    mutualProfiles: [{ id: other, name: 'Morgan', photo: 'data:image/png;base64,AA==' }],
    photo: '',
    context: 'Morgan · introduced',
    reply: 'Thanks',
    replyDetectedAt: 5,
    sentAt: 4,
    sentAtApproximate: true,
    thread: 'https://www.linkedin.com/messaging/thread/1/',
    invite: false,
  }
  const leads = kinds.map((state, i) => saved(state, `https://www.linkedin.com/in/p${i}/`, full))
  const board = { account, checked: 3, attempt: 2, error: 'empty', leads }
  // Boards can outlive their application, so an unknown job is kept too.
  const { db, file } = await store(t, { [jobA]: board, '999': { leads: [saved('draft')] } })
  const before = readFileSync(file, 'utf8')
  await importQueue(db)
  const { boards } = await queue(db)
  assert.deepEqual(Object.keys(boards).sort(), [jobA, '999'])
  assert.deepEqual(
    JSON.parse(JSON.stringify(boards[jobA])),
    // The app that was sending has gone, so that message can only be uncertain.
    {
      ...board,
      leads: leads.map((l) => ({ ...l, state: l.state === 'sending' ? 'uncertain' : l.state })),
    },
  )
  assert.equal(readFileSync(file, 'utf8'), before)
  // The file still says queued after the message has gone. It must never be read again.
  await db
    .updateTable('jobApplierOutreachLeads')
    .set({ state: 'sent' })
    .where('state', '=', 'queued')
    .execute()
  await importQueue(db)
  assert.equal((await states(db))[jobA].includes('queued'), false)
})
void test('An interrupted import leaves nothing behind and then completes', async (t) => {
  const bad = { [jobA]: { leads: [saved('draft'), saved('nonsense', other)] } }
  const { db, file } = await store(t, bad)
  await assert.rejects(importQueue(db))
  for (const table of ['jobApplierOutreachBoards', 'jobApplierOutreachState'] as const)
    assert.deepEqual(await db.selectFrom(table).selectAll().execute(), [])
  bad[jobA].leads[1].state = 'sent'
  writeFileSync(file, JSON.stringify({ boards: bad }))
  await Promise.all([importQueue(db), importQueue(db)])
  assert.deepEqual(await states(db), { [jobA]: ['draft', 'sent'] })
})
void test('Reply publishing imports first, and joins a transaction its caller holds', async (t) => {
  const { db } = await store(t, { [jobA]: { leads: [saved('replied', profile, { reply: 'Hi' })] } })
  await db.transaction().execute((tx) => publishReplies(tx))
  const events = await db.selectFrom('jobApplierEvents').select('jobId').execute()
  assert.deepEqual(events, [{ jobId: jobA }])
})
void test('One person cannot be approved on two applications, even past the code', async (t) => {
  const first = saved('draft')
  const second = saved('draft')
  const { raw, services } = await store(t, {
    [jobA]: { account, leads: [first] },
    [jobB]: { account, leads: [second] },
  })
  let started = 0
  const start = async () => ({ runId: 'run-' + ++started, started: true })
  const approve = (jobId: string, l: typeof first) =>
    outreach(
      services,
      { jobId, action: 'approve', id: l.id, revision: l.revision, text: l.text },
      start,
    )
  const view = await approve(jobA, first)
  assert.equal(view.leads[0].state, 'queued')
  assert.ok(view.deadline > Date.now())
  await assert.rejects(approve(jobB, second), /Review draft/)
  assert.equal(started, 1)
  const steal = (columns: string) => () =>
    raw.exec(`update job_applier_outreach_leads set ${columns} where job_id='${jobB}'`)
  assert.throws(steal(`state='queued', reserved_profile=profile`), /UNIQUE/)
  assert.throws(steal(`state='sending'`), /CHECK/)
  // Taking the approval back frees the person.
  const { revision } = view.leads[0]
  await outreach(services, { jobId: jobA, action: 'cancel', id: first.id, revision }, start)
  assert.equal((await approve(jobB, second)).leads[0].state, 'queued')
})
void test('An approval that cannot be saved leaves nothing to send', async (t) => {
  const l = saved('draft')
  const { db, services } = await store(t, { [jobA]: { account, leads: [l] } })
  const input = { jobId: jobA, action: 'approve' as const, id: l.id, revision: l.revision }
  // The app dies after the run starts and before the approval is saved.
  await assert.rejects(
    outreach(services, { ...input, text: l.text }, async () => {
      throw Error('killed')
    }),
    /killed/,
  )
  assert.deepEqual(await states(db), { [jobA]: ['draft'] })
})
void test('Only one run has the browser, and only its own rows are settled', async (t) => {
  const third = 'https://www.linkedin.com/in/third/'
  const { db, services } = await store(t, {
    [jobA]: { account, leads: [saved('queued'), saved('sent', third, { sentAt: 1 })] },
    [jobB]: { account, leads: [saved('queued', other)] },
  })
  assert.deepEqual(await dueReplyChecks(services), { jobIds: [], check: true })
  assert.equal(await approvalsSettled(db), true)
  assert.equal(await reserveBrowser(db, 'one', runs('one')), true)
  assert.equal(await reserveBrowser(db, 'one', runs('one')), true)
  assert.equal(await reserveBrowser(db, 'two', runs('one')), false)
  await assert.rejects(chooseMessages(db, 'two', runs('one')), /expired/)
  const { messages } = await chooseMessages(db, 'one', runs('one'))
  assert.equal(messages.length, 2)
  // Choosing again after a crash gives the same answer.
  assert.deepEqual((await chooseMessages(db, 'one', runs('one'))).messages, messages)
  const checked = await checkRecipients(services, { runId: 'one', messages })
  assert.deepEqual(checked.messages, messages)
  await db
    .updateTable('jobApplierOutreachLeads')
    .set({ state: 'sending' })
    .where('jobId', '=', jobA)
    .where('state', '=', 'queued')
    .execute()
  const died = { runId: 'one', reason: 'timeout' }
  await settleRun(db, { ...died, runId: 'two' })
  assert.deepEqual(await states(db), { [jobA]: ['sending', 'sent'], [jobB]: ['queued'] })
  await settleRun(db, died)
  await settleRun(db, died)
  assert.deepEqual(await states(db), { [jobA]: ['uncertain', 'sent'], [jobB]: ['blocked'] })
  const events = await db
    .selectFrom('jobApplierEvents')
    .select(['eventKey', 'jobId'])
    .where('eventKey', '=', 'outreach-worker:one')
    .execute()
  assert.deepEqual(events, [{ eventKey: 'outreach-worker:one', jobId: jobA }])
  assert.equal(await reserveBrowser(db, 'two', runs()), true)
})
void test('The daily limit holds approvals for another day, and unknown sends count', async (t) => {
  const third = 'https://www.linkedin.com/in/third/'
  const day = 86_400_000
  const claimedAt = Date.now()
  const tried = saved('uncertain', profile, { claimedAt })
  const draft = saved('draft', third)
  const { db, services } = await store(t, {
    [jobA]: { account, checked: Date.now(), leads: [tried, saved('queued', other)] },
    [jobB]: { account, checked: Date.now(), leads: [draft] },
  })
  const leads = () => db.updateTable('jobApplierOutreachLeads')
  assert.deepEqual((await saveCaps(db, { invitations: 1 })).invitations, { sent: 1, cap: 1 })
  // At the limit nothing starts: not the scheduled check, not a run, not a new approval.
  assert.equal(await monitoringDue(services, runs()), false)
  await reserveBrowser(db, 'one', runs('one'))
  assert.deepEqual((await chooseMessages(db, 'one', runs('one'))).messages, [])
  let started = 0
  const start = async () => ({ runId: 'run-' + ++started, started: true })
  const { revision, text } = draft
  await outreach(services, { jobId: jobB, action: 'approve', id: third, revision, text }, start)
  assert.deepEqual(await states(db), { [jobA]: ['uncertain', 'queued'], [jobB]: ['queued'] })
  // "It went out" is saved as sent around the time it was tried, and still counts today.
  const view = await outreach(
    services,
    { jobId: jobA, action: 'wentOut', id: profile, revision: tried.revision },
    start,
  )
  const { state, sentAt, sentAtApproximate } = view.leads[0]
  assert.deepEqual([state, sentAt, sentAtApproximate], ['sent', claimedAt, true])
  assert.deepEqual(view.today.invitations, { sent: 1, cap: 1 })
  assert.equal(started, 0)
  // The next day the count starts again, and one of the two waiting messages fits.
  assert.equal((await sendsToday(db, Date.now() + day)).invitations.sent, 0)
  await leads()
    .set({ claimedAt: Date.now() - day })
    .where('state', '=', 'sent')
    .execute()
  await leads().set({ approvedAt: 0 }).where('jobId', '=', jobB).execute()
  assert.equal(await monitoringDue(services, runs()), true)
  assert.equal((await chooseMessages(db, 'one', runs('one'))).messages.length, 1)
})
void test('One look at LinkedIn finds what was sent by hand, and never mistakes a name for a person', async (t) => {
  const at = (id: string) => `https://www.linkedin.com/in/${id}/`
  const draft = (id: string, more: object = {}) =>
    saved('draft', at(id), { connection: 'none', text: 'My draft', ...more })
  const claimedAt = Date.now() - 3_600_000
  const thread = 'invented-conversation'
  const { db, services } = await store(t, {
    [jobA]: {
      account,
      leads: [
        ...[draft('noted'), draft('answered'), draft('same-name'), draft('accepted'), draft('zoë')],
        saved('blocked', at('blank'), { connection: 'none' }),
        saved('uncertain', at('unsure'), { claimedAt, text: 'Went out?' }),
        saved('uncertain', at('older'), { claimedAt, text: 'Went out?' }),
        saved('sent', at('waiting'), {
          sentAt: 5,
          connection: 'pending',
          text: 'By the app',
          thread,
        }),
        saved('queued', at('queued'), { connection: 'none', text: 'Approved' }),
        saved('queued', at('keeps'), { connection: 'none', text: 'Approved' }),
        saved('sending', at('leaving')),
        draft('friend', { connection: 'connected' }),
      ],
    },
    [jobB]: { account, leads: [draft('answered'), draft('unseen')] },
  })
  const asked: string[] = []
  const wrote = (text: string, by = 'message', exact = true) => ({
    ...{ text, by, exact, at: new Date(claimedAt - 7 * 86_400_000).toISOString() },
  })
  const seen = (id: string, more: object) => ({ id: at(id), address: at(id), ...more })
  const people = [
    seen('noted', { connection: 'pending', sent: wrote('By hand', 'invitation', false) }),
    seen('answered', { connection: 'connected', sent: wrote('Hello by hand'), reply: 'Gladly' }),
    // The same name, but LinkedIn led to somebody else, or to nobody that was confirmed.
    { ...seen('same-name', { sent: wrote('To another') }), address: at('same-name-2') },
    { id: at('unseen'), connection: 'connected', sent: wrote('Only the name matched') },
    seen('accepted', { connection: 'connected' }),
    { ...seen('zoë', { connection: 'connected' }), address: at('zo%C3%AB') },
    seen('blank', { connection: 'pending' }),
    seen('unsure', { connection: 'pending', sent: wrote('Went  out?', 'invitation', false) }),
    seen('older', { connection: 'connected', sent: wrote('A greeting last week') }),
    // An assistant gave the reply in the shape of `sent`.
    { id: at('waiting'), thread, connection: 'connected', reply: { text: 'Thanks', exact: true } },
    seen('queued', { connection: 'pending', sent: wrote('By hand', 'invitation') }),
    seen('keeps', { connection: 'none' }),
    seen('friend', { connection: 'none' }),
    seen('leaving', { connection: 'connected', sent: wrote('By hand') }),
  ]
  const queued = taskQueue(db)
  setProviderForTests({
    id: 'stand-in',
    ...storedTask(queued, 'stand-in', {} as never),
    status: () => Promise.reject(new Error('Not asked')),
    start: async ({ taskId, runId, capability, deadlineMs, browser, prompt }) => {
      asked.push(prompt)
      const task = { taskId, runId, kind: capability, deadlineMs, browser, provider: 'stand-in' }
      await queued.store({ ...task, once: false }, Date.now(), {
        answer: JSON.stringify({ account, people }),
      })
    },
  })
  t.after(() => setProviderForTests(null))
  await reserveBrowser(db, 'one', runs('one'))
  await db
    .updateTable('jobApplierOutreachLeads')
    .set({ state: 'sending' })
    .where('profile', '=', at('leaving'))
    .execute()
  // Two messages had stopped before: one person was written to since, and the other was not.
  const stopBoard = (jobId: string, id: string) =>
    db
      .updateTable('jobApplierOutreachBoards')
      .set({ error: stopAt(at(id), 'A limit.', 'response') })
      .where('jobId', '=', jobId)
      .execute()
  await stopBoard(jobA, 'blank')
  await stopBoard(jobB, 'unseen')
  const { task } = await startCheck(services, { runId: 'one' }, { invocationId: 'a', runId: 'one' })
  assert.equal(asked.length, 1, 'one task for both applications')
  assert.equal(asked[0].match(/in\/answered\//g)?.length, 1, 'and each person once')
  assert.match(asked[0], /read the page again, up to three times[^]*read every part of each list/)
  assert.doesNotMatch(asked[0], /in\/leaving\/|My draft|Approved|By the app/)
  assert.equal((await loadBoard(db, jobB))?.search, 'monitor')
  assert.deepEqual(await saveCheck(services, { runId: 'one', task: task! }), { checked: true })
  const rows = async (jobId: string) =>
    Object.fromEntries(
      (await loadBoard(db, jobId))!.leads.map((l) => [
        l.id.split('/')[4],
        [l.state, l.connection, l.text],
      ]),
    )
  assert.deepEqual(await rows(jobA), {
    noted: ['sent', 'pending', 'By hand'],
    answered: ['replied', 'connected', 'Hello by hand'],
    'same-name': ['draft', 'none', 'My draft'],
    accepted: ['draft', 'connected', 'My draft'],
    zoë: ['draft', 'connected', 'My draft'],
    blank: ['sent', 'pending', ''],
    unsure: ['sent', 'pending', 'Went  out?'],
    older: ['uncertain', saved('draft').connection, 'Went out?'],
    waiting: ['replied', 'connected', 'By the app'],
    queued: ['sent', 'pending', 'By hand'],
    keeps: ['queued', 'none', 'Approved'],
    friend: ['draft', 'connected', 'My draft'],
    leaving: ['sending', saved('draft').connection, saved('draft').text],
  })
  // The approved message is given to no run any more, and the person is told why.
  await db.updateTable('jobApplierOutreachLeads').set({ approvedAt: 1 }).execute()
  const { messages } = await chooseMessages(db, 'one', runs('one'))
  assert.deepEqual(
    messages.map(({ id }) => id),
    [at('keeps')],
  )
  const told = await db
    .selectFrom('jobApplierEvents')
    .select(['jobId', 'summary'])
    .where('kind', '=', 'outreachStopped')
    .execute()
  assert.equal(told.length, 1)
  assert.match(told[0].summary, /was not sent, because you had already written to them/)
  // Its own reason stays with the message that still waits. An old failed look is forgotten.
  assert.equal((await loadBoard(db, jobA))!.error, undefined)
  assert.equal((await loadBoard(db, jobB))!.error, stopAt(at('unseen'), 'A limit.'))
  // On another application the same person stays a draft, which cannot go out.
  assert.deepEqual(await rows(jobB), {
    answered: ['draft', 'connected', 'My draft'],
    unseen: ['draft', 'none', 'My draft'],
  })
  const { leads, search, checked } = (await loadBoard(db, jobA))!
  assert.deepEqual([search, !!checked], [undefined, true])
  const [noted] = leads
  assert.deepEqual(
    [noted.sentAt, noted.sentAtApproximate, noted.invite],
    [claimedAt - 7 * 86_400_000, true, true],
  )
  const start = async () => assert.fail('nothing may start')
  const approve = (jobId: string, l: (typeof leads)[number]) =>
    outreach(
      services,
      { jobId, action: 'approve', id: l.id, revision: l.revision, text: l.text },
      start,
    )
  await assert.rejects(approve(jobA, noted), /Already processed/)
  await assert.rejects(approve(jobB, (await loadBoard(db, jobB))!.leads[0]), /Review draft/)
  // The same answer saved again changes nothing.
  assert.deepEqual(await saveCheck(services, { runId: 'one', task: task! }), { checked: false })
})
void test('Replies are looked for at the interval, sooner after a failure, and never where nobody is waited for', async (t) => {
  const hour = 3_600_000
  const now = Date.now()
  const open = (at: number, id: string, more: object = {}) => ({
    ...{ account, checked: at, attempt: at, leads: [saved('sent', id, { sentAt: 1 })] },
    ...more,
  })
  const { db, raw, services } = await store(t, {
    [jobA]: open(now - 3 * hour, profile),
    [jobB]: open(now - 2 * hour, other),
  })
  const look = async (at = now) => {
    const { at: next, check } = await replyChecks(db, () => jobs(services), at)
    return { next: next && (next - now) / hour, check }
  }
  type Times = { attemptedAt?: number; checkedAt?: number; error?: string }
  const set = (jobId: string, values: Times) =>
    db.updateTable('jobApplierOutreachBoards').set(values).where('jobId', '=', jobId).execute()
  assert.deepEqual(await look(), { next: 3, check: false })
  saveSettings({ linkedinIntervalHours: 1 })
  assert.deepEqual(await look(), { next: -2, check: true })
  // A failure holds the next look back for half an hour.
  await set(jobA, { attemptedAt: now, error: 'timeout' })
  assert.deepEqual(await look(), { next: 0.5, check: false })
  assert.equal((await look(now + hour / 2)).check, true)
  // LinkedIn asks for the person, so it is left alone for a whole interval.
  saveSettings({ linkedinIntervalHours: 6 })
  // The failed look does not take the place of the reason a message was stopped for.
  const looking = {
    search: 'monitor' as const,
    searchRun: 'gone',
    error: stopAt(profile, 'A limit.'),
  }
  await db.updateTable('jobApplierOutreachBoards').set(looking).where('jobId', '=', jobA).execute()
  await settleRun(db, { runId: 'gone', reason: 'review' })
  assert.equal((await loadBoard(db, jobA))!.error, stopAt(profile, 'A limit.', 'review'))
  await set(jobA, { attemptedAt: now })
  assert.deepEqual(await look(now + 5 * hour), { next: 6, check: false })
  // A search for the other application worked since. The failed look is still to be made up for.
  await set(jobA, { attemptedAt: now - hour, checkedAt: now - 99 * hour })
  await set(jobB, { attemptedAt: now, checkedAt: now })
  assert.equal((await look()).check, true)
  await set(jobA, { attemptedAt: now - hour / 4 })
  assert.deepEqual(await look(), { next: 0.25, check: false })
  // An application of another LinkedIn account fails at every look, and that asks for no other.
  await set(jobA, { error: 'account' })
  assert.deepEqual(await look(), { next: 5.75, check: false })
  await set(jobA, { attemptedAt: now, checkedAt: now - 3 * hour, error: 'review' })
  await set(jobB, { attemptedAt: now - 2 * hour, checkedAt: now - 2 * hour })

  const seen = async (paused = false) => {
    const known = { jobs: await jobs(services), setup: null, paused, mailRuns: false }
    return (await readChecks({ kysely: db }, known, now)).map((c) => [c.kind, c.state, c.reason])
  }
  assert.deepEqual(await seen(), [
    ['mail', 'idle', null],
    ['linkedin', 'waiting', 'linkedin'],
  ])
  saveSettings({ mailbox: 'person@example.org' })
  assert.deepEqual((await seen())[0], ['mail', 'due', null])
  assert.deepEqual((await seen(true))[0], ['mail', 'waiting', 'paused'])
  // A closed application and one whose people all answered have nothing to look for.
  raw.exec(
    `update job_applier_applications set data_json=json_set(data_json,'$.status','Rejected') where job_id='${jobA}'`,
  )
  raw.exec(`update job_applier_outreach_leads set state='replied' where job_id='${jobB}'`)
  assert.deepEqual(await look(now + 99 * hour), { next: null, check: false })
  assert.deepEqual((await seen())[1], ['linkedin', 'idle', null])
  saveSettings({ linkedinEnabled: false, enabled: false })
  assert.deepEqual(await seen(), [
    ['mail', 'off', null],
    ['linkedin', 'off', null],
  ])
})
void test('A message approved while the run was starting can still be cancelled', async (t) => {
  const { db } = await store(t, {
    [jobA]: { account, leads: [saved('queued')] },
    [jobB]: { account, leads: [saved('queued', other)] },
  })
  await importQueue(db)
  const approved = (jobId: string, ago: number) =>
    db
      .updateTable('jobApplierOutreachLeads')
      .set({ approvedAt: Date.now() - ago })
      .where('jobId', '=', jobId)
      .execute()
  await approved(jobA, 15_000)
  await approved(jobB, 5_000)
  assert.equal(await approvalsSettled(db), false)
  assert.equal(await reserveBrowser(db, 'one', runs('one')), true)
  const { messages } = await chooseMessages(db, 'one', runs('one'))
  assert.deepEqual(
    messages.map((message) => message.jobId),
    [jobA],
  )
})
void test('Work named by a run that has ended is never sent by the next one', async (t) => {
  const { db } = await store(t, {
    [jobA]: { account, leads: [saved('queued')] },
    [jobB]: { account, leads: [saved('queued', other)] },
  })
  await importQueue(db)
  const set = (jobId: string, values: { state?: 'sending'; runId: string }) =>
    db.updateTable('jobApplierOutreachLeads').set(values).where('jobId', '=', jobId).execute()
  await set(jobA, { state: 'sending', runId: 'dead' })
  await set(jobB, { runId: 'dead' })
  assert.equal(await reserveBrowser(db, 'next', runs('next')), true)
  assert.deepEqual((await chooseMessages(db, 'next', runs('next'))).messages, [])
  assert.deepEqual(await states(db), { [jobA]: ['uncertain'], [jobB]: ['blocked'] })
})
void test('A run held by Pause keeps its browser and its messages', async (t) => {
  const { db } = await store(t, { [jobA]: { account, leads: [saved('queued')] } })
  const held = { getRun: async () => ({ status: 'suspended' }) as never }
  assert.equal(await reserveBrowser(db, 'held', held), true)
  assert.equal(await reserveBrowser(db, 'next', held), false)
  const { messages } = await chooseMessages(db, 'held', held)
  assert.equal(messages.length, 1)
  await db.updateTable('jobApplierOutreachState').set({ browserRun: 'next' }).execute()
  assert.deepEqual((await chooseMessages(db, 'next', held)).messages, [])
  assert.deepEqual(await states(db), { [jobA]: ['queued'] })
})
void test('An application that was closed or never submitted blocks its approved message', async (t) => {
  const { db, raw, services } = await store(t, { [jobA]: { account, leads: [saved('queued')] } })
  raw.exec(
    `update job_applier_applications set data_json=json_set(data_json,'$.status','Rejected')`,
  )
  await reserveBrowser(db, 'one', runs('one'))
  const { messages } = await chooseMessages(db, 'one', runs('one'))
  assert.equal(messages.length, 1)
  assert.deepEqual(await checkRecipients(services, { runId: 'one', messages }), { messages: [] })
  assert.deepEqual(await states(db), { [jobA]: ['blocked'] })
})
void test('Saved boards round-trip new leads in order', async (t) => {
  const { db } = await store(t)
  await importQueue(db)
  const { b } = setup()
  await saveBoard(db, jobA, b)
  await addLead(db, jobA, 0, b.leads[0])
  const loaded = await loadBoard(db, jobA)
  assert.equal(loaded?.account, account)
  assert.equal(loaded?.leads[0].revision, b.leads[0].revision)
})
void test('A reused note names nothing of the earlier person, employer or job', () => {
  const from = {
    name: 'Alexandra Sample',
    title: 'Recruiter',
    ...{ company: 'Fictive Holding', employer: 'Fictive Holding' },
  }
  const note = (text: string, specific: string[] = []) => ({
    ...{
      ...from,
      jobTitle: 'Senior Product Manager, Maps',
      lineId: 1,
      group: 'recruiter',
    },
    ...{ role: 'Product', text, specific },
    names: { person: ['alex'], employer: ['Mapling'], job: ['Maps PM'] },
  })
  const to = {
    name: 'Dr. Robin New',
    title: 'Recruiter',
    ...{ company: 'Invented', employer: 'Invented' },
    jobTitle: 'Head of Tea',
  }
  const text = (source: ReturnType<typeof note>, next = to) => reuse(source, next)?.text
  const brand = note(
    "Hi alex, I applied for Mapling's Maps PM role. I built a business like Maplings.",
  )
  assert.deepEqual(reuse(brand, to), {
    text: "Hi Robin, I applied for Invented's Head of Tea role. I built a business like Invented.",
    same: true,
  })
  // For the same job at the same employer, its words are true as they are.
  const { company, employer, jobTitle } = brand
  const there = { ...to, company, employer }
  assert.equal(text(brand, { ...there, jobTitle }), brand.text.replace('alex', 'Robin'))
  // For another job there, the brand may be another as well.
  assert.match(text(brand, there) ?? '', /for Fictive Holding's Head of Tea role/)
  // The greeting stays when its sentence goes, and so does what leaned on that sentence.
  const seen = 'Hi Alex, I saw you lead hiring at Mapling.'
  const leaning = note(seen + ' \n\n Curious how. I like what you build.', [seen, 'Curious how.'])
  assert.equal(text(leaning), 'Hi Robin,\n\nI like what you build.')
  const given = (line: string) => reuse(leaning, to, [{ old: seen, new: line }])?.text
  assert.equal(
    given('Hi Robin, I saw you lead tea.'),
    'Hi Robin, I saw you lead tea.\n\nI like what you build.',
  )
  // A sentence that names the earlier brand is not taken.
  assert.equal(given('I saw Mapling.'), text(leaning))
  // Without a name to greet, or with an earlier name left, there is no draft rather than a wrong one.
  assert.equal(text(note('Hello there, I would like to connect.')), undefined)
  const bad = note('Hi Alex, I like FICTIVE HOLDING a lot.')
  assert.equal(text(bad), undefined)
  // To somebody who leads a company that the employer owns: neither of the two names stays.
  const owned = (line: string) => ({ ...note(line), company: 'Plumb Labs', employer: 'Pome Group' })
  const founder = 'Hi Alex, I admire Plumb Labs and applied for the Maps PM role.'
  assert.equal(
    text({ ...owned(founder), names: { ...brand.names, employer: ['Plumb'] } }),
    'Hi Robin, I admire Invented and applied for the Head of Tea role.',
  )
  const both = owned('Hi Alex, I admire Plumb Labs, and Pome Group is a good home for it.')
  const part = { ...to, company: 'Invented Tea' }
  assert.equal(
    text(both, part),
    'Hi Robin, I admire Invented Tea, and Invented is a good home for it.',
  )
  // Somebody at the employer itself has no second name to put there.
  assert.equal(text(both), undefined)
  // The next approved note takes the place of one that does not work. An adapted one is checked too.
  const drafted = (
    tight: boolean,
    answer?: string,
    from: string | null = 'M1',
    because: object = {},
  ) => {
    const rows = [bad, { ...brand, lineId: 2, ...because }]
    const choices = new Map([['recruiter', { tight, rows }]])
    const person = { lead: { ...lead, name: to.name }, to, choices, others: [] }
    const notes = [{ lead: lead.id, group: 'recruiter', from, text: answer }]
    return draftsFrom({ people: [person] } as never, { notes }).get(lead.id)
  }
  assert.deepEqual(drafted(true), { text: text(brand), from: 2 })
  assert.equal(drafted(false, 'Hi Robin, I like what Mapling builds.'), undefined)
  assert.equal(drafted(false, 'I like what Invented builds.'), undefined)
  assert.equal(drafted(false, 'Hi Robin, I like what Invented builds.')?.from, 1)
  // One that was changed for a reason is taken only where the assistant chose it, and never stands
  // in for another. Once its reason turned out to set no condition it is like any other.
  const modest = { reason: 'A modest request, because I know little about maps.' }
  assert.equal(drafted(true, undefined, 'M1', modest), undefined)
  assert.equal(drafted(true, undefined, 'M2', modest)?.from, 2)
  assert.equal(drafted(true, undefined, 'M1', { ...modest, condition: '' })?.from, 2)
  // A new text where another note could be reused is refused. Where every note has a reason it is
  // not, as long as it names nothing of them.
  const anew = (text: string, rows: object[]) => {
    const choices = new Map([['recruiter', { tight: true, rows }]])
    const person = { lead: { ...lead, name: to.name }, to, choices, others: [] }
    const context = { groups: ['recruiter'], people: [person] } as never
    const notes = [{ lead: lead.id, group: 'recruiter', from: null, text }]
    const allowed = draftAnswer(context).safeParse({ notes }).success
    return [allowed, draftsFrom(context, { notes }).get(lead.id)?.text]
  }
  const fresh = 'Hi Robin, I built tea tools for years.'
  const reasoned = { ...brand, ...modest }
  assert.deepEqual(anew(fresh, [reasoned]), [true, fresh])
  assert.deepEqual(anew('Hi Robin, I like Mapling.', [reasoned]), [true, undefined])
  assert.deepEqual(anew(fresh, [brand, reasoned]), [false, text(brand)])
})
void test('A contact keeps the company of their title, and its owner only with what says so', async (t) => {
  const at = (id: string) => `https://www.linkedin.com/in/${id}/`
  const person = (id: string, role: string, more: object = {}) =>
    saved('sent', at(id), { name: id, role, text: 'Hello ' + id, ...more })
  const { db, services } = await store(t, {
    [jobA]: {
      account,
      leads: [
        person('founder', 'Founder & CEO, Plumb Labs'),
        person('recruiter', 'Recruiter at Example'),
        person('agent', 'Partner at Seekers'),
        person('quiet', 'Engineer'),
        person('one', 'Lead, Quince'),
        person('two', 'Designer at Quince'),
      ],
    },
  })
  await importQueue(db)
  const words = 'Example’s Plumb Labs team plans tools.'
  const details = JSON.stringify({ match: words })
  await db
    .updateTable('jobApplierJobs')
    .set({ detailsJson: details })
    .where('jobId', '=', jobA)
    .execute()
  const queued = taskQueue(db)
  let answer: object = {}
  let asked = ''
  setProviderForTests({
    id: 'stand-in',
    ...storedTask(queued, 'stand-in', {} as never),
    status: () => Promise.reject(new Error('Not asked')),
    start: async ({ taskId, runId, capability, deadlineMs, prompt }) => {
      asked = prompt
      const task = { taskId, runId, kind: capability, deadlineMs, provider: 'stand-in' }
      await queued.store({ ...task, once: false }, Date.now(), { answer: JSON.stringify(answer) })
    },
  })
  t.after(() => setProviderForTests(null))
  const says = (id: string, company: string | null, relation: string, quote?: string) => ({
    ...{ lead: at(id), company, relation, quote },
  })
  answer = {
    contacts: [
      says('founder', 'plumb labs', 'part', words),
      says('recruiter', 'Example', 'same'),
      // Words that stand nowhere, a company that no title names, and two people who agree.
      says('agent', 'Seekers', 'part', 'Example bought Seekers.'),
      says('quiet', 'Guessed Inc', 'part', words),
      says('one', 'Quince', 'unknown'),
      says('two', 'Quince', 'unknown'),
    ],
  }
  assert.deepEqual(await companiesDue(db), [jobA])
  const step = { invocationId: 'where', runId: 'where' }
  const { task } = await askCompanies(db, { runId: 'where', jobId: jobA }, step)
  assert.match(asked, /"title":"Founder & CEO, Plumb Labs".*Plumb Labs team plans tools/)
  const before = (await loadBoard(db, jobA))!.leads.map(({ revision }) => revision)
  assert.deepEqual(await saveCompanies(db, { jobId: jobA, task: task! }), { read: 6 })
  const start = async () => ({ runId: 'none', started: false })
  const { leads } = await outreach(services, { jobId: jobA, action: 'read' }, start)
  assert.deepEqual(
    leads.map(({ company, relation, source, companyId }) => [
      ...[company, relation, source?.from, !!companyId],
    ]),
    [
      ['Plumb Labs', 'part', 'record', true],
      ['Example', 'same', undefined, false],
      ['Seekers', 'unknown', undefined, true],
      ['', 'unknown', undefined, false],
      ['Quince', 'part', 'titles', true],
      ['Quince', 'part', 'titles', true],
    ],
  )
  assert.equal(leads[0].source?.quote, words)
  assert.deepEqual(
    leads.map(({ revision }) => revision),
    before,
    'a draft that is being typed is not disturbed',
  )
  assert.deepEqual(await companiesDue(db), [])
  // What was sent to the founder is kept under their company, beside the employer.
  await takeInSent(db)
  const kept = await db
    .selectFrom('jobApplierApprovedMessages')
    .select(['company', 'personCompany'])
    .where('personName', '=', 'founder')
    .executeTakeFirst()
  assert.deepEqual(kept, { company: 'Example', personCompany: 'Plumb Labs' })
  // Another title can name another company.
  const board: Board = { account, leads: [{ ...leads[0], state: 'draft' }] }
  merge(board, { account, leads: [{ ...lead, id: at('founder'), role: 'Advisor' }] })
  assert.equal(board.leads[0].company, undefined)
})
void test('A job that its company only posted is with the client, as the posting or the person says', async (t) => {
  const waiting = (id: string, text: string, draft: string) =>
    saved('draft', `https://www.linkedin.com/in/${id}/`, { connection: 'none', text, draft })
  const { db, services } = await store(t, {
    [jobA]: {
      account,
      leads: [waiting('as-drafted', 'Hi, Example!', 'Hi, Example!'), waiting('changed', 'B', 'A')],
    },
  })
  await importQueue(db)
  const archivePath = 'archive/42/0001-a.html'
  const unread = { archivePath, postedForSource: null }
  await db.updateTable('jobApplierJobs').set(unread).where('jobId', '=', jobA).execute()
  const words = 'We’re working with a leading foundational AI lab'
  writeFileSync(
    join(process.env.JOB_APPLIER_ROOT!, 'outputs/opportunity-scout', archivePath),
    `<article><p>${words} to find experts.</p></article>`,
  )
  assert.deepEqual(await jobsToRead(db), [jobA])
  assert.match(await whoHiresPrompt(db, [jobA]), /"company":"Example","posting":"We’re working/)
  const quote = words.replace('’', "'")
  const reads = async (answer: object) => {
    const jobs = [{ jobId: jobA, hires: 'client' as const, ...answer }]
    const kept = await saveWhoHiresRead(db, [jobA], { jobs })
    return { ...kept, found: await postedFor(db, jobA) }
  }
  // A quote or a name that the posting does not have is no fact.
  for (const wrong of [{ quote: 'Our client is a bank.' }, { hires: 'company' as const, quote }])
    assert.deepEqual(await reads(wrong), { read: 1, changed: false, found: null })
  const guessed = await reads({ quote, client: 'Famous Lab', described: 'a famous lab' })
  assert.deepEqual([guessed.found?.client, guessed.found?.named], [null, false])
  const { found } = await reads({ quote, described: 'a foundational AI lab' })
  const lab = { client: 'a foundational AI lab', named: false, byPerson: false }
  assert.deepEqual(found, { ...lab, quote: words })
  assert.deepEqual(await jobsToRead(db), [])
  // A draft for the other employer is written again, and never one that the person changed.
  const { leads } = (await loadBoard(db, jobA))!
  const texts = leads.map(({ text, draft }) => [text, draft])
  assert.deepEqual(texts, [
    ['', undefined],
    ['B', 'A'],
  ])
  const context = (await draftContext(db, jobA))!
  assert.match(
    draftPrompt(context, jobA),
    /Never write that the applicant wants to work at Example/,
  )
  const row = (await jobs(services)).find(({ id }) => id === jobA)
  assert.deepEqual(row?.postedFor, found)
  const clients = () => services.catalogSheets.clients!()
  assert.deepEqual(await clients(), { [jobA]: '' })
  // The person's word wins, also over a later reading.
  await saveWhoHires(db, { jobId: jobA, hires: 'named', client: 'Plumb Harbor' })
  assert.equal((await reads({ quote })).found?.client, 'Plumb Harbor')
  assert.deepEqual(await clients(), { [jobA]: 'Plumb Harbor' })
  await saveWhoHires(db, { jobId: jobA, hires: 'company' })
  assert.equal((await reads({ quote })).found, null)
})
void test('A draft is an approved note to the same kind of person, and never what the person typed', async (t) => {
  const at = (id: string) => `https://www.linkedin.com/in/${id}/`
  const open = (id: string, name: string, role: string, more: object = {}) =>
    saved('draft', at(id), { connection: 'none', text: '', name, role, ...more })
  const recruiter = (id: string, name: string, state: string, text: string) => ({
    ...open(id, name, 'Recruiter'),
    state,
    text,
  })
  const note =
    'Hi Alex, I applied for the Head of Product role at Example. We met at the invented fair. Glad to connect.'
  const { db, services } = await store(t, {
    [jobA]: {
      account,
      leads: [
        recruiter('sender', 'Alex Sample', 'queued', note),
        recruiter('regret', 'Kim Regret', 'draft', 'Taken back'),
        open('tight', 'Robin New', 'Talent Partner'),
        open('loose', 'Sam Founder', 'Founder'),
        open('typed', 'Li Typing', 'Recruiter'),
        open('friend', 'Zoë Friend', 'Recruiter', { connection: 'connected' }),
      ],
    },
  })
  await importQueue(db)
  await writeTargets(db, {
    roles: [{ name: 'Product', titles: ['Head of Product'] }],
    industries: [],
  })
  const leads = () => db.updateTable('jobApplierOutreachLeads')
  const texts = async () =>
    Object.fromEntries((await loadBoard(db, jobA))!.leads.map((l) => [l.id.split('/')[4], l.text]))
  const approved = () =>
    db.selectFrom('jobApplierApprovedMessages').select(['personName', 'outcome']).execute()

  // The note counts as approved when the run takes it up, and one taken back never does.
  await leads().set({ approvedAt: 0 }).where('state', '=', 'queued').execute()
  await reserveBrowser(db, 'one', runs('one'))
  assert.equal((await chooseMessages(db, 'one', runs('one'))).messages.length, 1)
  assert.deepEqual(await approved(), [{ personName: 'Alex Sample', outcome: null }])
  // Sent, it is the same message to the same person, and so is one entered twice.
  await leads().set({ state: 'sent', invite: 1 }).where('profile', '=', at('sender')).execute()
  assert.equal(await takeInSent(db), 0)
  // Accepted since, which only the lead for one of two jobs knows, and the check kept no kind.
  const shown = async () => (await messageRows(db, jobA))[0].message?.outcome
  await addLead(db, jobB, 0, { ...recruiter('sender', 'Alex Sample', 'sent', note) } as never)
  assert.equal(await shown(), 'sent')
  const there = () => leads().where('profile', '=', at('sender')).where('jobId', '=', jobB)
  await there().set({ connection: 'connected', invite: null }).execute()
  assert.equal(await shown(), 'accepted')
  // A first message to somebody who was connected already is not an invitation.
  await there().set({ invite: 0 }).execute()
  assert.equal(await shown(), 'sent')
  await there().set({ invite: 1 }).execute()
  const byHand = {
    ...{
      name: 'Kim Regret',
      profile: at('regret'),
      title: 'Recruiter',
      company: 'Example',
    },
    ...{ jobId: jobA, jobTitle: 'Head of Product', text: 'Hello Kim, by hand.' },
    ...{ sentOn: '2026-01-05', approximate: true, outcome: 'accepted' as const },
  }
  assert.deepEqual(await takeInByHand(db, byHand), { added: true, marked: 1 })
  // Entered again, also without the profile, it is still that one note. Only its outcome changes.
  const again = { ...byHand, outcome: 'replied' as const }
  assert.deepEqual(await takeInByHand(db, again), { added: false, marked: 0 })
  assert.equal((await takeInByHand(db, { ...again, profile: undefined })).added, false)
  // A note about no job in the app, to somebody without a profile.
  const founder = { ...byHand, name: 'Dana Elsewhere', title: 'CEO', company: 'Invented GmbH' }
  const { profile: _profile, jobId: _jobId, ...jobless } = founder
  await takeInByHand(db, { ...jobless, text: 'Hello Dana, I admire Invented GmbH. Shall we talk?' })
  assert.deepEqual(
    (await approved()).map(({ outcome }) => outcome),
    [null, 'replied', 'accepted'],
  )
  assert.deepEqual((await texts()).regret, byHand.text)

  // Why the person changed a note, also said after it went out. It goes with the approved note, and
  // the revision stays, so nothing that waits or is being typed is disturbed.
  const said = 'Modest, because I do not know their market.'
  const view = (input: object) =>
    outreach(services, { jobId: jobA, ...input } as never, async () => ({
      runId: 'none',
      started: false,
    }))
  const of = (now: Awaited<ReturnType<typeof view>>, id: string) =>
    now.leads.find((each) => each.id === at(id))!
  const revision = of(await view({ action: 'read' }), 'sender').revision
  const spoken = of(
    await view({ action: 'reason', id: at('sender'), reason: said + '\n' }),
    'sender',
  )
  assert.deepEqual([spoken.reason, spoken.revision, spoken.state], [said, revision, 'sent'])
  // The draft is kept beside a note whoever sent it, also when the note was taken in before.
  await leads()
    .set({ draft: 'Hello Kim, a stiff draft.' })
    .where('profile', '=', at('regret'))
    .execute()
  await takeInSent(db)
  const beside = await db
    .selectFrom('jobApplierApprovedMessages')
    .select(['draft', 'changeReason'])
    .orderBy('lineId')
    .execute()
  assert.deepEqual([beside[0].changeReason, beside[1].draft], [said, 'Hello Kim, a stiff draft.'])
  // A text that an assistant puts in is its draft, and stays so once the person changes it.
  const edit = async (text: string, more: object = {}) => {
    const { revision } = of(await view({ action: 'read' }), 'friend')
    return of(await view({ action: 'edit', id: at('friend'), revision, text, ...more }), 'friend')
  }
  assert.equal((await edit('From the chat', { drafted: true })).draft, 'From the chat')
  assert.equal((await edit('Mine now')).draft, 'From the chat')
  await leads().set({ text: '', draft: null }).where('profile', '=', at('friend')).execute()

  // The assistant sorts them, here with a group in another spelling and a sentence about one person.
  assert.match((await sortPrompt(db)) ?? '', /We met at the invented fair/)
  const sort = (id: number, group: string, specific: string[] = [], role = 'product') => ({
    ...{ id, group, role, specific, person: [], employer: [], job: [] },
  })
  await saveSorted(db, {
    messages: [
      sort(1, 'Recruiter ', ['We met at the invented fair.', 'Not in the text.']),
      sort(2, 'recruiter'),
      // About a kind of role the person does not look for.
      sort(3, 'founder or executive', [], 'Gardener'),
    ],
  })
  assert.equal(await sortPrompt(db), null)
  // Another reason is read again, and may set a condition.
  const sayMore = () => view({ action: 'reason', id: at('sender'), reason: said + ' At all.' })
  await sayMore()
  assert.match((await sortPrompt(db)) ?? '', /"changedBecause":"Modest, .* At all\."/)
  const when = 'Only where the market is new to the job seeker.'
  await saveSorted(db, { messages: [{ ...sort(1, 'recruiter'), condition: when }] })
  assert.equal((await approvedTable(db)).find(({ lineId }) => lineId === 1)?.condition, when)
  // Taken away, the note is reused like any other again.
  await view({ action: 'reason', id: at('sender'), reason: ' ' })
  assert.equal(await sortPrompt(db), null)
  // Sorted before the names were marked: it is sorted once more, and until then nothing is drafted.
  const marks = db.updateTable('jobApplierApprovedMessages').where('lineId', '=', 1)
  await marks.set({ specificJson: '["We met at the invented fair."]' }).execute()
  const early = { invocationId: 'early', runId: 'early' }
  const held = await startDraft(db, { runId: 'early', jobId: jobA }, early)
  assert.deepEqual([held.task, await hasUnsorted(db)], [null, true])
  // One from before the company of the person was told from the employer waits as well, and keeps
  // its kind, whatever the answer says now.
  const second = db.updateTable('jobApplierApprovedMessages').where('lineId', '=', 3)
  await second.set({ personCompany: null, company: 'Pome Group' }).execute()
  const late = { ...sort(3, 'recruiter'), company: 'Invented GmbH' }
  await saveSorted(db, { messages: [late] })
  const [corrected] = await approvedTable(db)
  assert.deepEqual(
    [corrected.company, corrected.employer, corrected.group],
    ['Invented GmbH', 'Pome Group', 'founder or executive'],
  )
  const marked = {
    ...sort(1, 'recruiter', ['We met at the invented fair.']),
    person: ['alex'],
  }
  // As it stands in the text, without the possessive, and nothing that is not there.
  await saveSorted(db, {
    messages: [
      {
        ...marked,
        employer: ["example's", 'Elsewhere'],
        job: ['Head of Product'],
      },
    ],
  })
  assert.equal(await hasUnsorted(db), false)
  const [first] = (await approvedTable(db)).filter(({ lineId }) => lineId === 1)
  assert.deepEqual(
    [first.group, first.role, first.specific, first.names],
    [
      ...['recruiter', 'Product', ['We met at the invented fair.']],
      { person: ['Alex'], employer: ['Example'], job: ['Head of Product'] },
    ],
  )

  // The answer's shape allows only the order the person set: the same kind of role and person first.
  const queued = taskQueue(db)
  let shape: z.ZodType | undefined
  let asked = ''
  let answer: object = {}
  setProviderForTests({
    id: 'stand-in',
    ...storedTask(queued, 'stand-in', {} as never),
    status: () => Promise.reject(new Error('Not asked')),
    start: async ({ taskId, runId, capability, deadlineMs, schema, prompt }) => {
      asked = prompt
      // As it reaches the assistant: only what JSON Schema can say.
      shape = z.fromJSONSchema(z.toJSONSchema(schema) as never)
      const task = { taskId, runId, kind: capability, deadlineMs, provider: 'stand-in' }
      await queued.store({ ...task, once: false }, Date.now(), { answer: JSON.stringify(answer) })
    },
  })
  t.after(() => setProviderForTests(null))
  const lead = (id: string, more: object) => ({ lead: at(id), ...more })
  const same = lead('tight', { group: 'recruiter', from: 'M1' })
  const adapted = lead('loose', {
    ...{ group: 'founder or executive', from: 'M3' },
    text: 'Hello Sam, I admire what Example builds. Shall we talk?',
  })
  const typed = lead('typed', { group: 'recruiter', from: 'M2' })
  const direct = lead('friend', { text: 'Hello Zoë, good to see your work.' })
  answer = { notes: [same, adapted, typed, direct] }
  // A rule about messages reaches the assistant only for words that change anyway.
  const rules = ['recruiter', 'founder or executive'].map((personGroup, i) => ({
    ...{ ruleId: 'r' + i, pattern: 0, personGroup, text: 'Rule for ' + personGroup },
    ...{ kind: 'style' as const, section: 'any' as const, origin: 'learned' as const },
    ...{ status: 'suggested' as const, createdMs: i },
  }))
  await db.insertInto('jobApplierLearningRules').values(rules).execute()
  const plain = { invocationId: 'plain', runId: 'plain' }
  await startDraft(db, { runId: 'plain', jobId: jobA }, plain)
  assert.doesNotMatch(asked, /preferences|Rule for/, 'nothing changes until one is on')
  await db.updateTable('jobApplierLearningRules').set({ status: 'on' }).execute()
  const step = { invocationId: 'draft', runId: 'draft' }
  const { task } = await startDraft(db, { runId: 'draft', jobId: jobA }, step)
  type Told = { lead: string; choices: Record<string, object>; preferences: object }
  const data = JSON.parse(asked.slice(asked.lastIndexOf('Data: ') + 6)) as { people: Told[] }
  const told = (id: string) => data.people.find((each) => each.lead === at(id))!
  // A note that is reused whole comes with no rule.
  assert.deepEqual(told('tight').choices.recruiter, { how: 'same', from: ['M2', 'M1'] })
  const founders = { how: 'adapt', from: ['M3'], preferences: ['Rule for founder or executive'] }
  assert.deepEqual(told('loose').choices['founder or executive'], founders)
  assert.deepEqual(Object.values(told('friend').preferences).flat().length, 2)
  const takes = (note: object) => shape!.safeParse({ notes: [note] }).success
  assert.deepEqual(
    [
      takes(same),
      // Words of its own where an approved note has to be reused.
      takes({ ...same, text: 'Hello Robin, something new.' }),
      // A note to another kind of person, and none where that kind of person has some.
      takes({ ...same, from: 'M3' }),
      takes({ ...same, from: null, text: 'Hello Robin, something new.' }),
      takes(adapted),
      // Somebody an earlier note went to.
      takes({ ...adapted, text: 'Hello Sam, Dana Elsewhere said we should talk.' }),
    ],
    [true, false, false, false, true, false],
  )
  // Meanwhile the person writes to one of them.
  await leads()
    .set({ text: 'Mine', revision: crypto.randomUUID() })
    .where('profile', '=', at('typed'))
    .execute()
  assert.deepEqual(await saveDraft(db, { jobId: jobA, task: task! }), { drafted: 3 })
  const { tight, loose, typed: kept, friend } = await texts()
  assert.deepEqual(
    [tight, loose, kept, friend],
    [
      // The name is new, and the sentence about the earlier person is gone.
      'Hi Robin, I applied for the Head of Product role at Example. Glad to connect.',
      'Hello Sam, I admire what Example builds. Shall we talk?',
      'Mine',
      'Hello Zoë, good to see your work.',
    ],
  )
  assert.deepEqual(
    (await view({ action: 'read' })).leads.slice(2, 4).map(({ from }) => [from?.name, from?.same]),
    [
      ['Alex Sample', false],
      ['Dana Elsewhere', false],
    ],
  )
  assert.deepEqual((await startDraft(db, { runId: 'draft', jobId: jobA }, step)).task, null)
})
