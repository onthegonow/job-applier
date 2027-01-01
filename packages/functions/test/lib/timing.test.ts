// The other tests let every pause pass at once and call the schedules themselves. This is where
// the real times are checked, in what Pikku compiled and runs.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { pikkuState } from '@pikku/core/state'
import { parseDurationString } from '@pikku/core/utils'
import { longestWait } from '../../src/functions/assistant/text-task.function.js'
import { defaultApprovalSeconds, outreachApprovalSeconds } from '../../src/lib/outreach-approval.js'
import { usageLimitBackoffMs } from '../../src/providers/usage-limit.js'
import '../../.pikku/pikku-bootstrap.gen.js'

type Node = {
  flow?: string
  stepNameExpr?: unknown
  duration?: string
  /** The value a pause takes its length from, when a step computes it. */
  expression?: string
  everyExpr?: string
  timeoutExpr?: string
  expiryExpr?: string
  rpcName?: string
  compensate?: boolean
  options?: { retryDelay?: string }
}
const workflows = Object.entries(pikkuState(null, 'workflows', 'meta')).map(
  ([name, meta]) => [name, Object.values(meta.nodes ?? {}) as Node[]] as const,
)

void test('each schedule runs as often as the app needs', () => {
  const schedules = Object.entries(pikkuState(null, 'scheduler', 'meta'))
  assert.deepEqual(Object.fromEntries(schedules.map(([name, meta]) => [name, meta.schedule])), {
    checkListingsToday: '40 * * * *',
    goOnWithLostRuns: '* * * * *',
    monitorOutreach: '*/5 * * * *',
    pollInbox: '*/5 * * * *',
    pollOutcomes: '*/5 * * * *',
    recoverClinicSearch: '*/10 * * * *',
    recoverCompanyResearch: '0 * * * *',
    recoverJobSearch: '*/10 * * * *',
    recoverPeerStudies: '* * * * *',
    recoverRequirements: '*/10 * * * *',
    renewSearchIdeas: '30 * * * *',
    resendBugReports: '20 * * * *',
    resumeCatalogSync: '* * * * *',
    startSavedRequests: '* * * * *',
    wakeWaitingThread: '* * * * *',
  })
})

void test('each pause and wait lasts as long as it should', () => {
  const waits = workflows.flatMap(([name, nodes]) =>
    nodes
      .filter((node) => ['sleep', 'waitFor', 'approval'].includes(node.flow ?? ''))
      .map((node) => [
        name + ': ' + String(node.stepNameExpr),
        [node.duration || node.expression, node.everyExpr, node.timeoutExpr, node.expiryExpr]
          .filter(Boolean)
          .join(' for '),
      ]),
  )
  assert.deepEqual(Object.fromEntries(waits), {
    'askForClinics: tpl,Wait out the usage limit ,item,again,': 'wait',
    'backUpTextTask: Look at the task': '30s for data,within',
    'checkListings: Pause before the jobs page': '20s',
    'checkListings: Pause before the second look': '20s',
    'checkListings: Wait for the browser': '30s for 12h',
    'checkListings: tpl,Pause before ,item,jobId,': '20s',
    'commentOnPeers: tpl,Wait out the usage limit ,item,again,': 'wait',
    'compareRequirements: tpl,Wait out the usage limit ,item,turn,': 'wait',
    'connectorCatalogPlan: The connector confirms the planned rows': '15min',
    'dispatchCodex: Wait for this job': '15s for 1h',
    'dispatchCodex: Wait for the answer': '15s for 12h',
    'dispatchCodex: tpl,Wait for the answer again ,item,again,': '15s for 12h',
    'dispatchCodex: tpl,Wait for the person ,item,round,': '15s for 24h',
    'dispatchCodex: tpl,Wait for the person’s browser ,item,round,': '15s for 12h',
    'dispatchCodex: tpl,Wait out the usage limit ,item,again,': 'wait',
    'extractRequirements: tpl,Wait out the usage limit ,item,turn,': 'wait',
    'findClinics: Wait for the browser': '30s for 24h',
    'generateReviewedDocument: Wait for the comparison': '10s for 24h',
    'generateReviewedDocument: Wait for the coverage asked for before': '10s for 24h',
    'generateReviewedDocument: Wait for the requirements': '10s for 24h',
    'generateReviewedDocument: tpl,Wait out the usage limit on the coverage ,item,again,':
      'judgeWait',
    'generateReviewedDocument: tpl,Wait out the usage limit on the draft ,item,again,': 'draftWait',
    'generateReviewedDocument: tpl,Wait out the usage limit on the full draft ,item,again,':
      'fullWait',
    'generateReviewedDocument: tpl,Wait out the usage limit on the review ,item,again,':
      'reviewWait',
    'interviewReply: Approve the interview reply': '',
    'interviewReply: tpl,Wait out the usage limit on the look ,item,again,': 'checkWait',
    'interviewReply: tpl,Wait out the usage limit on the proposal ,item,again,': 'proposalWait',
    'interviewReply: tpl,Wait out the usage limit on the send ,item,again,': 'sendWait',
    'keepApprovedLines: Let the later edit settle': '30s',
    'keepApprovedLines: tpl,Let the edits settle ,item,round,': '30s',
    'learnFromChoices: Let the later choice settle': '30s',
    'learnFromChoices: tpl,Let the choices settle ,item,round,': '30s',
    'learnFromPeers: tpl,Let the votes settle ,item,round,': '30s',
    'learnFromPeers: tpl,Wait out the usage limit ,item,again,': 'wait',
    'linkedinOutreach: Collect simultaneous approvals': '`${data.approvalSeconds ?? 15}s`',
    'linkedinOutreach: Wait for the browser': '30s for 24h',
    'linkedinOutreach: Wait for the last approval': '2s for 5min',
    'prepareMainResume: Review the main résumé': '',
    'prepareMainResume: tpl,Wait out the usage limit ,item,again,': 'wait',
    'readInterviewTranscript: tpl,Wait out the usage limit ,item,again,': 'wait',
    'readWhoHires: tpl,Wait out the usage limit ,item,turn,': 'wait',
    'refreshLetterPdf: Let consecutive autosaves settle': '1s',
    'researchCompany: Give the website an hour to recover': '1h',
    'resendBugReport: Send it until it arrives': '15min for 1d',
    'reviewApplication: Review the prepared application': '7d',
    'reviewApplicationInbox: tpl,Wait out the usage limit ,item,turn, ,item,again,': 'wait',
    'scoreChangedSearch: Let the later change settle': '30s',
    'scoreChangedSearch: tpl,Let their changes settle ,item,round,': '30s',
    'scoreInterviewAnswers: tpl,Wait out the usage limit ,item,again,': 'wait',
    'scoreJobs: tpl,Wait out the usage limit ,item,again,': 'wait',
    'searchForJobs: Wait for the browser': '30s for 24h',
    'studyRolePeers: Wait for the browser': '30s for 24h',
    'studyRolePeers: tpl,Wait out the usage limit on ,item,part, ,item,again,': 'wait',
    'suggestSearch: tpl,Wait out the usage limit ,item,again,': 'wait',
    'waitForTextTask: The task ended': '',
    'waitForTextTask: Wait for a browser that is signed in': '30s for 24h',
    'wakeMainThread: Wait for the thread to read it': '15s for 5min',
  })
  // Both the pause above and the check of an approval's age use this unless it is configured.
  assert.equal(defaultApprovalSeconds, 15)
  assert.equal(longestWait, '12h')
  // A wait named after a variable lasts as `checkUsageLimit` says: until the assistant's reset
  // time and a minute, or this long when it gives none.
  assert.equal(usageLimitBackoffMs, 60 * 60_000)
})

void test('a run that fails after a wait for a task ends as failed, not as compensated', () => {
  const waits = workflows.flatMap(([, nodes]) =>
    nodes.filter(({ rpcName }) => rpcName === 'waitForTextTask'),
  )
  assert.ok(waits.length > 0)
  assert.ok(waits.every(({ compensate }) => compensate === false))
})

void test('a step that failed is tried again within ten seconds', () => {
  const delays = workflows.flatMap(([name, nodes]) =>
    nodes.flatMap(({ options, stepNameExpr }) =>
      options?.retryDelay ? [[name, stepNameExpr, options.retryDelay] as const] : [],
    ),
  )
  assert.ok(delays.length > 0)
  assert.deepEqual(
    delays.filter(([, , delay]) => parseDurationString(delay as '1s') > 10_000),
    [],
  )
})

void test('an approval can be taken back for 15 seconds, unless whole seconds are configured', async () => {
  const configured = (value?: string) => outreachApprovalSeconds({ get: () => value } as never)
  assert.equal(await configured('3'), 3)
  for (const none of [undefined, '', '0', '-5', '1.5', 'soon'])
    assert.equal(await configured(none), 15)
})
