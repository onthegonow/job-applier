import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'
import { operate } from '../../../../scripts/lead.js'
import { jobApplierPaths, writeJson } from '../../src/job-applier/storage.js'
import { saveMail } from '../../src/mail/mail-store.js'
import { MailItem } from '../../src/mail/mail.schemas.js'
import { assistantServer, mcpClient } from '../lib/fixtures/assistant-server.js'

const generated = (file: string) =>
  JSON.parse(readFileSync(fileURLToPath(new URL('../../.pikku/' + file, import.meta.url)), 'utf8'))

/**
 * The page route of each tool. `readOpportunity` joins two others, the page has a file picker, and
 * it reads scores with the whole interview. A page never browses, and forks and merges are talked over.
 */
const tools: Record<string, string | null> = {
  readOnboarding: '/onboarding/read',
  chooseAssistant: null,
  findResumes: null,
  saveMainResume: '/onboarding/resume/save',
  readMainResume: '/onboarding/resume/open',
  getResumeReading: '/onboarding/resume/reading',
  approveMainResume: '/onboarding/resume/approve',
  readResumeAgain: '/onboarding/resume/again',
  saveResumePreferences: '/onboarding/resume/preferences',
  listResumes: null,
  setMainResume: null,
  forkResume: null,
  readResumeBranches: '/resume/branches/read',
  createResumeBranch: '/resume/branches/create',
  updateResume: null,
  setResumeFolder: null,
  previewResumeMerge: null,
  mergeResumeUp: null,
  importResumes: null,
  exportResumePdfs: null,
  exportLetterPdf: null,
  suggestJobSearch: '/onboarding/search/suggest',
  saveJobSearch: '/onboarding/search/save',
  readSearchTargets: '/search/targets/read',
  saveSearchTargets: '/search/targets/save',
  readTracks: '/search/tracks/read',
  saveTrack: '/search/tracks/save',
  removeTrack: '/search/tracks/remove',
  readSearchPriorities: '/search/priorities/read',
  saveSearchPriorities: '/search/priorities/save',
  finishOnboarding: '/onboarding/finish',
  setUpBrowser: '/browser/setup',
  browseInBackground: null,
  startJobSearch: '/search/run/start',
  readJobSearchRun: '/search/run/read',
  startRequirementExtraction: '/editor/requirements/extract',
  readRequirementExtraction: '/editor/requirements/extraction',
  startRequirementComparison: null,
  readRequirementComparison: null,
  readRequirementLines: '/editor/requirement-lines',
  readApprovedLine: '/editor/approved-line',
  recordSentNote: '/editor/approved-messages/sent-by-hand',
  listResumeRules: '/editor/rules/list',
  switchResumeRule: '/editor/rules/switch',
  readActionItems: '/editor/actions',
  readThreadNews: null,
  markResultsSeen: '/editor/actions/seen',
  readOpportunity: null,
  addJob: null,
  sayWhoHires: '/editor/who-hires',
  readJobTracker: '/editor/tracker',
  changeJobTracker: '/editor/tracker/change',
  setTrackerArchive: '/editor/tracker/archive',
  getPause: '/editor/pause',
  setPause: '/editor/pause/set',
  readAgentUpdates: '/editor/events',
  listMailToSettle: '/mail/review',
  settleMail: '/mail/settle',
  refreshIntervals: '/editor/refresh/intervals',
  manageOutreach: '/editor/outreach',
  readResumePlan: '/editor/generation/resume',
  readLetterOutline: '/editor/outline/read',
  startDocumentGeneration: '/editor/generation/start',
  getDocumentGeneration: '/editor/generation/status',
  answerResumeQuestion: '/editor/generation/answer',
  decideDocumentProposal: '/editor/generation/decide',
  startApplicationReview: '/job-applier/runs/application',
  getJobApplierRun: '/job-applier/runs/:runId',
  decideApplicationReview: '/job-applier/runs/:runId/review',
  listLocalSubmissionForms: '/forms/jobs/:jobId',
  formPreferences: '/forms/preferences',
  goOnInBrowser: '/forms/go-on',
  startAnswerFill: '/forms/fill/start',
  readAnswerFill: '/forms/fill/read',
  getLocalSubmissionForm: '/forms/jobs/:jobId/:formId',
  editLocalSubmissionAnswer: '/forms/answers',
  getInterviewReplies: '/interviews/replies',
  saveInterviewReplyDraft: '/interviews/reply-draft',
  decideInterviewReply: '/interviews/reply-decision',
  settleInterviewReplySend: '/interviews/reply-outcome',
  readInterviewPrep: '/interviews/prep',
  readInterviewScores: null,
  startInterviewScoring: '/interviews/score',
  listPeerStudies: '/peers/list',
  readPeerStudy: '/peers/read',
  startPeerStudy: '/peers/start',
  votePeerProfile: '/peers/vote',
  decidePeerSuggestion: '/peers/decide',
  placePeerSuggestions: null,
  deletePeerStudy: '/peers/delete',
  commentOnPeerExamples: '/peers/comment',
  learnFromPeerPicks: '/peers/learn',
  readHealthProspects: '/health-outreach/read',
  addHealthProspects: null,
  startClinicSearch: '/health-outreach/search/start',
  readClinicSearch: '/health-outreach/search/read',
  openPage: null,
}

/** Why the main agent has no tool for a function a page calls: by wiring file, or by name. */
const withoutTool: Record<string, string> = {
  readAssistantRemarks: 'a page can influence these words, so no assistant gets them back',
  'assistant.http.ts': 'Workers and the waiter carry tasks. The main thread only hands them out.',
  'open-page.http.ts': 'How an open page hears and answers openPage.',
  'operator.http.ts':
    'These routes are how a main thread lists and calls the tools and reads its updates.',
  'provider.http.ts': 'Choosing and setting up the assistant is the person’s, in Settings.',
  'setup.http.ts': 'A new install is set up in the window.',
  'views.http.ts': 'How a page looks is the person’s choice, made on the page itself.',
  'preview.http.ts': 'Only the window shows that it is a preview copy.',
  'notify.http.ts': 'The menu bar and Mac notifications read these.',
  saveResumeRule: 'Rules are written on the Preferences page.',
  confirmResumeRule: 'Learned rules are the person’s to keep or forget.',
  forgetResumeRule: 'Learned rules are the person’s to keep or forget.',
  setResumeLearning: 'Whether rules are used at all is the person’s, on the Preferences page.',
  correctChoice: 'Only the person says why they starred a job. The line under it asks.',
  readRunRules: 'The rules behind a suggestion are shown beside it, in the editor.',
  startRuleSuggestions: 'Rules are suggested by themselves. Asking sooner is a button of the page.',
  readRuleSuggestions: 'Rules are suggested by themselves. Asking sooner is a button of the page.',
  removeRequirementLine: 'What a line does not show is said beside the line.',
  fillApprovedLines: 'Runs by itself at launch.',
  'assessment.http.ts': 'Document review belongs to the editor and its own worker.',
  'editor.http.ts': 'Documents are edited in the editor, which this version leaves alone.',
  'letter-pdf.http.ts': 'The window repairs missing files when it opens.',
  'workflow-packet.http.ts': 'A prepared file is shown to the person, not returned as data.',
  'scout.http.ts': 'Discovery starts from a capture the person makes in their own browser.',
  'sheet-sync.http.ts': 'Google Sheets sync is unsupported.',
  'codex.http.ts': 'The tracker row and the overview carry each browser request’s state.',
  'company.http.ts': 'Read on its own page. Nothing waits on it.',
  setRequirementPriority: 'Requirement order is set beside the document it ranks.',
  getJobRequirements: 'The requirements are read beside the document they rank.',
  requestResumeUpload: 'The main agent gives a path or text. Only the window uploads a file.',
  startInterviewReading: 'Transcripts are added and read on the Interviews page.',
  getInterviews: 'Transcripts are added and read on the Interviews page.',
  getInterview: 'Transcripts are added and read on the Interviews page.',
  requestTranscriptUpload: 'Transcripts are added and read on the Interviews page.',
  importUploadedTranscript: 'Transcripts are added and read on the Interviews page.',
  importPastedTranscript: 'Transcripts are added and read on the Interviews page.',
  attachInterview: 'Transcripts are added and read on the Interviews page.',
  deleteInterview: 'Transcripts are added and read on the Interviews page.',
  changeLetterOutline: 'Documents are edited in the editor, which this version leaves alone.',
  startDiscovery: 'Discovery starts from a capture the person makes in their own browser.',
  getJobBoards: 'Discovery starts from a capture the person makes in their own browser.',
  mailSettings: 'Which mailbox is read is the person’s setting.',
  listMailboxes: 'Which mailbox is read is the person’s setting.',
  findMailboxes: 'Which mailbox is read is the person’s setting.',
  outreachLimits: 'The daily send limit is a safeguard the person sets.',
  changeHealthProspect: 'What to do with a clinic, and what was sent, is the person’s to say.',
  deleteHealthProspect: 'What to do with a clinic, and what was sent, is the person’s to say.',
  getAppUpdates: 'Updates are installed from the window.',
  reportFoundUpdate: 'Updates are installed from the window.',
  prepareForUpdate: 'Updates are installed from the window.',
  finishUpdate: 'Updates are installed from the window.',
  draftBugReport: 'A bug report is the person’s to read and send.',
  sendBugReport: 'A bug report is the person’s to read and send.',
  getBrowserRequest: 'The browser worker reads its own request.',
  captureLocalSubmissionForm: 'The browser worker saves what it read.',
  focusApplication: 'Brings a browser tab to the front for a person to look at.',
  readSubmittedApplication: 'Read on its own page. Nothing waits on it.',
  readEarlierVersion: 'Read on its own page. Nothing waits on it.',
  listLocalSubmissionAnswerHistory: 'The answer catalogue is edited on its own page.',
  listLocalApprovedAnswerEvidence: 'The answer catalogue is edited on its own page.',
  listLocalSubmissionQuestions: 'The answer catalogue is edited on its own page.',
  editLocalSubmissionQuestion: 'The answer catalogue is edited on its own page.',
}

void test('every function a page calls has a tool or a written reason', () => {
  const offered = (generated('mcp/mcp.gen.json').tools as { name: string }[]).map((t) => t.name)
  assert.deepEqual(offered.sort(), Object.keys(tools).sort())
  // Pikku wants each call written out, so the list of what can be called is kept by hand. A tool
  // that is offered and missing there answers "No such tool."
  const source = new URL('../../src/functions/operator/operator.function.ts', import.meta.url)
  const callable = readFileSync(fileURLToPath(source), 'utf8').matchAll(
    /^ {6}(\w+): \(\) => rpc\.invoke\('(\w+)', data\),$/gm,
  )
  assert.deepEqual(
    [...callable].map(([, name, called]) => name === called && name).sort(),
    offered,
    'callOperatorTool calls every tool that is offered, and no other',
  )
  type Route = { pikkuFuncId: string; route: string; sourceFile: string }
  const routes = Object.values(
    generated('http/pikku-http-wirings-meta.gen.json') as Record<string, Record<string, Route>>,
  )
    .flatMap((byRoute) => Object.values(byRoute))
    .filter((route) => route.sourceFile.includes('/src/wirings/'))
  const unexplained = routes
    .filter(({ pikkuFuncId: name, sourceFile }) => {
      const reason = withoutTool[name] ?? withoutTool[sourceFile.split('/').at(-1) ?? '']
      // Exactly one of the two: a tool with a reason is as wrong as neither.
      return Object.hasOwn(tools, name) === Boolean(reason)
    })
    .map((route) => route.pikkuFuncId)
  assert.deepEqual(unexplained, [])
  for (const [name, path] of Object.entries(tools))
    if (path) assert.equal(routes.find((r) => r.route === path)?.pikkuFuncId, name, name)
})

const mailbox = 'test@example.org'
const waiting = (messageId: string) =>
  MailItem.parse({
    messageId,
    threadId: 't-' + messageId,
    direction: 'received',
    sentAt: Date.UTC(2020, 0, 1),
    sender: 'Synthetic Sender <sender@example.org>',
    subject: 'Synthetic subject',
    kind: 'interview_requested',
    summary: 'Synthetic summary',
    jobId: null,
    candidates: [],
    state: 'review',
    movesForward: 'no',
  })

async function setup(t: TestContext) {
  const server = await assistantServer()
  t.after(() => server.close())
  const { access } = server
  writeJson(join(jobApplierPaths().local, 'inbox-settings.json'), { mailbox, enabled: false })
  const post = async (path: string, body: unknown, origin = new URL(access.url).origin) => {
    const response = await fetch(access.url + path, {
      method: 'POST',
      headers: { Origin: origin, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
    return { status: response.status, body: (await response.json().catch(() => null)) as unknown }
  }
  const page = async (path: string, body: unknown = {}) => (await post(path, body)).body
  /** A tool call as either assistant makes it. A refusal has the route's status and words. */
  const call = (name: string, input?: unknown) => post('/assistant/tools/call', { name, input })
  const tool = async (name: string, input?: unknown) =>
    ((await call(name, input)).body as { result?: unknown }).result
  return { ...server, post, page, call, tool }
}

void test('a tool returns what its page route returns, and both assistants get one list', async (t) => {
  const { root, db, access, page, tool, post } = await setup(t)
  await saveMail(db, mailbox, [waiting('m1')])

  for (const name of ['readActionItems', 'readJobTracker', 'getPause', 'listMailToSettle'])
    assert.deepEqual(await tool(name), await page(tools[name]!), name)
  const mail = (await tool('listMailToSettle')) as { mail: { messageId: string }[] }
  assert.deepEqual(
    mail.mail.map((each) => each.messageId),
    ['m1'],
  )
  const overview = (await tool('readActionItems')) as { items: { jobId: string | null }[] }
  assert.deepEqual(await tool('readOpportunity', { jobId: '42' }), {
    job: null,
    activity: [],
    items: overview.items.filter((item) => item.jobId === '42'),
    working: [],
    contacts: [],
  })

  // One list, from Pikku's own tool manifest, for the plugin and for the command line.
  const { tools: listed } = (await page('/assistant/tools/list')) as {
    tools: {
      name: string
      description: string
      inputSchema: { type: string }
    }[]
  }
  assert.deepEqual(listed.map((each) => each.name).sort(), Object.keys(tools).sort())
  for (const each of listed) assert.ok(each.description && each.inputSchema.type === 'object')
  assert.deepEqual(await operate(['tools'], access.url), { tools: listed })
  assert.deepEqual(await operate(['tool', 'getPause'], access.url), {
    result: await tool('getPause'),
  })
  assert.deepEqual(
    await operate(['tool', 'settleMail', '{"messageId":"absent","jobId":null}'], access.url),
    { error: 'Message not found.' },
  )
  const client = mcpClient(root)
  t.after(client.close)
  await client.ready
  assert.deepEqual(JSON.parse((await client.tool('list_app_tools')).text), { tools: listed })
  const viaPlugin = await client.tool('call_app_tool', { name: 'getPause' })
  assert.deepEqual(JSON.parse(viaPlugin.text), await tool('getPause'))
  const refused = await client.tool('call_app_tool', {
    name: 'settleMail',
    input: { messageId: 'absent', jobId: null },
  })
  assert.deepEqual(refused, { text: 'Message not found.', isError: true })

  // The same guard as the pages: another site's script is turned away.
  assert.equal(
    (await post('/assistant/tools/call', { name: 'getPause' }, 'https://x.test')).status,
    403,
  )
})

void test('a tool that changes something runs the page’s function once, and refuses as it does', async (t) => {
  const { db, page, call, tool, post } = await setup(t)
  await saveMail(db, mailbox, [waiting('m1'), waiting('m2')])
  const state = (messageId: string) =>
    db
      .selectFrom('jobApplierMail')
      .select(['state', 'filedBy'])
      .where('messageId', '=', messageId)
      .executeTakeFirstOrThrow()

  // The agent's answer is the page's answer: the same row, settled once, whoever is second.
  assert.deepEqual(await tool('settleMail', { messageId: 'm1', jobId: null }), {
    settled: 'dismissed',
  })
  assert.deepEqual(await page('/mail/settle', { messageId: 'm1', jobId: null }), {
    settled: 'already',
  })
  assert.deepEqual(await page('/mail/settle', { messageId: 'm2', jobId: null }), {
    settled: 'dismissed',
  })
  assert.deepEqual(await tool('settleMail', { messageId: 'm2', jobId: null }), {
    settled: 'already',
  })
  assert.deepEqual(await state('m1'), await state('m2'))
  assert.deepEqual(await tool('listMailToSettle'), { mail: [] })

  // Work the agent pauses is paused in the window, and the reverse.
  const paused = await tool('setPause', { paused: true })
  assert.deepEqual(paused, await page('/editor/pause'))
  assert.equal((paused as { person: boolean }).person, true)
  await page('/editor/pause/set', { paused: false })
  assert.deepEqual(await tool('getPause'), { person: false, update: false })

  // A rule the person asks for is switched on as by their click, and the page shows it.
  const typed = { resume: null, kind: 'style', section: 'any', titleGroup: null }
  await page('/editor/rules/save', { ...typed, text: 'Keep every sentence short.' })
  type Listed = { rules: { ruleId: string; status: string }[] }
  const [rule] = ((await tool('listResumeRules')) as Listed).rules
  assert.equal(rule.status, 'off')
  const asked = { ruleId: rule.ruleId, on: true }
  assert.deepEqual(await tool('switchResumeRule', asked), { problem: null })
  assert.equal(((await page('/editor/rules/list')) as Listed).rules[0].status, 'on')
  await tool('switchResumeRule', { ...asked, on: false })
  assert.deepEqual(await tool('listResumeRules'), await page('/editor/rules/list'))
  assert.equal(((await page('/editor/rules/list')) as Listed).rules[0].status, 'off')

  // An interval is one setting, whoever changes it, and the other one keeps its value.
  assert.deepEqual(await tool('refreshIntervals', { linkedin: 12 }), { email: 0, linkedin: 12 })
  assert.deepEqual(await page('/editor/refresh/intervals', { email: 3 }), {
    ...{ email: 3, linkedin: 12 },
  })
  assert.equal(((await page('/editor/mail/settings')) as { enabled: boolean }).enabled, true)
  assert.deepEqual(await tool('refreshIntervals', { email: 0, linkedin: 0 }), {
    ...{ email: 0, linkedin: 0 },
  })
  assert.equal((await call('refreshIntervals', { email: 2 })).status, 422)

  // A refusal is the route's own, in status and words, and only a listed tool can be called.
  const absent = { messageId: 'absent', jobId: null }
  const strip = ({ status, body }: Awaited<ReturnType<typeof post>>) => {
    const { errorId: _, ...rest } = body as { errorId: string }
    return { status, ...rest }
  }
  assert.deepEqual(
    strip(await call('settleMail', absent)),
    strip(await post('/mail/settle', absent)),
  )
  assert.deepEqual(
    strip(await call('setPause', { paused: 'yes' })),
    strip(await post('/editor/pause/set', { paused: 'yes' })),
  )
  assert.deepEqual(await tool('getPause'), { person: false, update: false })
  for (const name of ['mailSettings', 'outreachLimits', 'claimAssistantTask', 'constructor'])
    assert.equal((await call(name, {})).status, 404, name)
})

void test('a page is shown once, in the window first, and never later', async (t) => {
  const { hub, pageLimits, page, call, tool } = await setup(t)
  const shows = { path: '/app/settings', tab: null, jobId: null, heading: 'Settings', busy: null }
  const answer = async (body: object) =>
    ((await page('/editor/open-page', body)) as { yours: boolean }).yours
  const ask = { page: 'settings', focus: 'email' }
  type Opened = { state: string; host: string | null; busy: string | null; shows: unknown }
  const heard: { topic: string; id: string; to: string; search: object }[] = []
  // Only who answers is waited for, so that a slow machine changes nothing.
  const hears = (on: string, then: (id: string) => Promise<unknown>, show = 2000) => {
    heard.length = 0
    hub.hear = async (topic, data) => {
      Object.assign(pageLimits, topic === 'open-page:' + on ? { take: 2000, show } : { take: 5 })
      const request = data as (typeof heard)[number]
      heard.push({ ...request, topic })
      if (topic === 'open-page:' + on) await then(request.id)
    }
  }

  // Nobody is there: it says so, and a page that comes later gets nothing.
  hears('nobody', async () => {})
  assert.equal(((await tool('openPage', ask)) as Opened).state, 'none')
  assert.deepEqual(
    heard.map(({ topic, to, search }) => [topic, to, search]),
    ['window', 'window', 'browser', 'browser'].map((host) => [
      'open-page:' + host,
      '/app/settings',
      { focus: 'email' },
    ]),
  )
  assert.equal(await answer({ id: heard[0]!.id }), false)
  assert.equal(await answer({ id: heard[0]!.id, shows }), false)

  // The window takes it, so no tab is asked, and only the first to take it has it.
  const taken: boolean[] = []
  hears('window', async (id) => {
    taken.push(await answer({ id }), await answer({ id }), await answer({ id, shows }))
  })
  const { message: _, ...opened } = (await tool('openPage', ask)) as Opened & { message: string }
  const at = { page: 'settings', jobId: null, title: null, company: null, heading: 'Settings' }
  assert.deepEqual(opened, { state: 'open', host: 'window', busy: null, shows: at })
  assert.deepEqual([taken, heard.length], [[true, false, true], 1])

  const states: [object, string][] = [
    [{ ...shows, busy: 'typing' }, 'offered'],
    [{ ...shows, path: '/app', tab: 'stats' }, 'other'],
  ]
  for (const [now, state] of states) {
    hears('browser', async (id) => (await answer({ id })) && answer({ id, shows: now }))
    const { state: said, host } = (await tool('openPage', ask)) as Opened
    assert.deepEqual([said, host], [state, 'browser'])
  }
  hears('window', (id) => answer({ id }), 5)
  assert.equal(((await tool('openPage', ask)) as Opened).state, 'unanswered')

  // Only the app's own pages, and only jobs it knows. Nothing is asked of a page for these.
  hears('window', async () => {})
  const refused: [object, number][] = [
    [{ page: 'https://x.test' }, 422],
    [{ page: '/app/settings' }, 422],
    [{ page: 'resume' }, 400],
    [{ page: 'resume', jobId: '42' }, 404],
    [{ page: 'tracker', jobId: '42' }, 400],
    [{ page: 'settings', focus: 'https://x.test' }, 400],
  ]
  for (const [input, status] of refused)
    assert.equal((await call('openPage', input)).status, status, JSON.stringify(input))
  assert.deepEqual(heard, [])
})
