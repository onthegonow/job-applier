// The other tests let every pause pass at once and call the schedules themselves. This is where
// the real times are checked, in what Pikku compiled and runs.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { pikkuState } from '@pikku/core/state'
import { parseDurationString } from '@pikku/core/utils'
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
  options?: { retryDelay?: string }
}
const workflows = Object.entries(pikkuState(null, 'workflows', 'meta')).map(
  ([name, meta]) => [name, Object.values(meta.nodes ?? {}) as Node[]] as const,
)

void test('each schedule runs as often as the app needs', () => {
  const schedules = Object.entries(pikkuState(null, 'scheduler', 'meta'))
  assert.deepEqual(Object.fromEntries(schedules.map(([name, meta]) => [name, meta.schedule])), {
    monitorOutreach: '*/5 * * * *',
    pollInbox: '*/5 * * * *',
    pollOutcomes: '*/5 * * * *',
    recoverCompanyResearch: '0 * * * *',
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
    'checkAssistant: Wait for the answer': '3s for 10min',
    'checkText: Wait for the answer': '30s for 12h',
    'connectorCatalogPlan: The connector confirms the planned rows': '15min',
    'dispatchCodex: Wait for this job': '15s for 1h',
    'dispatchCodex: Wait for the answer': '15s for 12h',
    'dispatchCodex: tpl,Wait for the answer again ,item,again,': '15s for 12h',
    'dispatchCodex: tpl,Wait out the usage limit ,item,again,': 'wait',
    'generateReviewedDocument: Wait for the draft': '15s for 12h',
    'generateReviewedDocument: Wait for the review': '15s for 12h',
    'generateReviewedDocument: tpl,Wait for the draft again ,item,again,': '15s for 12h',
    'generateReviewedDocument: tpl,Wait for the review again ,item,again,': '15s for 12h',
    'generateReviewedDocument: tpl,Wait out the usage limit on the draft ,item,again,': 'draftWait',
    'generateReviewedDocument: tpl,Wait out the usage limit on the review ,item,again,':
      'reviewWait',
    'interviewReply: Approve the interview reply': '',
    'interviewReply: Wait for the look at the sent mail': '15s for 12h',
    'interviewReply: Wait for the proposal': '15s for 12h',
    'interviewReply: Wait for the send': '15s for 12h',
    'interviewReply: tpl,Wait for the look at the sent mail again ,item,again,': '15s for 12h',
    'interviewReply: tpl,Wait for the proposal again ,item,again,': '15s for 12h',
    'interviewReply: tpl,Wait for the send after the limit ,item,again,': '15s for 12h',
    'interviewReply: tpl,Wait out the usage limit on the look ,item,again,': 'checkWait',
    'interviewReply: tpl,Wait out the usage limit on the proposal ,item,again,': 'proposalWait',
    'interviewReply: tpl,Wait out the usage limit on the send ,item,again,': 'sendWait',
    'linkedinOutreach: Collect simultaneous approvals': '15s',
    'linkedinOutreach: Wait for the browser': '30s for 24h',
    'linkedinOutreach: Wait for the last approval': '2s for 5min',
    'linkedinOutreach: Wait for the people found': '15s for 12h',
    'linkedinOutreach: tpl,Wait for the message to ,item,message,id,': '15s for 12h',
    'linkedinOutreach: tpl,Wait for the replies for ,item,jobId,': '15s for 12h',
    'prepareMainResume: Review the main résumé': '',
    'prepareMainResume: Wait a few minutes for the reading': '3s for 5min',
    'prepareMainResume: Wait for the reading': '15s for 12h',
    'prepareMainResume: tpl,Wait for the reading again ,item,again,': '15s for 12h',
    'prepareMainResume: tpl,Wait out the usage limit ,item,again,': 'wait',
    'readInterviewTranscript: Wait for the reading': '15s for 12h',
    'readInterviewTranscript: tpl,Wait for the reading again ,item,again,': '15s for 12h',
    'readInterviewTranscript: tpl,Wait out the usage limit ,item,again,': 'wait',
    'refreshLetterPdf: Let consecutive autosaves settle': '1s',
    'researchCompany: Give the website an hour to recover': '1h',
    'resendBugReport: Send it until it arrives': '15min for 1d',
    'reviewApplication: Review the prepared application': '7d',
    'reviewApplicationInbox: tpl,Wait for the decisions ,item,turn,': '30s for 12h',
    'reviewApplicationInbox: tpl,Wait for the decisions again ,item,turn, ,item,again,':
      '30s for 12h',
    'reviewApplicationInbox: tpl,Wait out the usage limit ,item,turn, ,item,again,': 'wait',
    'scoreInterviewAnswers: Wait for the scores': '15s for 12h',
    'scoreInterviewAnswers: tpl,Wait for the scores again ,item,again,': '15s for 12h',
    'scoreInterviewAnswers: tpl,Wait out the usage limit ,item,again,': 'wait',
    'suggestRules: Wait for the rules': '30s for 12h',
    'scoreJobs: Wait for the scores': '15s for 12h',
    'scoreJobs: tpl,Wait for the scores again ,item,again,': '15s for 12h',
    'scoreJobs: tpl,Wait out the usage limit ,item,again,': 'wait',
    'suggestSearch: Wait a few minutes for the ideas': '3s for 5min',
    'suggestSearch: Wait for the ideas': '15s for 12h',
    'suggestSearch: tpl,Wait for the ideas again ,item,again,': '15s for 12h',
    'suggestSearch: tpl,Wait out the usage limit ,item,again,': 'wait',
    'wakeMainThread: Wait for the thread to read it': '15s for 5min',
  })
  // A wait named after a variable lasts as `checkUsageLimit` says: until the assistant's reset
  // time and a minute, or this long when it gives none.
  assert.equal(usageLimitBackoffMs, 60 * 60_000)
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
