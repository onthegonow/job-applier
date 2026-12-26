// The other tests let every pause pass at once and call the schedules themselves. This is where
// the real times are checked, in what Pikku compiled and runs.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { pikkuState } from '@pikku/core/state'
import { parseDurationString } from '@pikku/core/utils'
import '../../.pikku/pikku-bootstrap.gen.js'

type Node = {
  flow?: string
  stepNameExpr?: unknown
  duration?: string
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
    resumeCatalogSync: '* * * * *',
    startSavedRequests: '* * * * *',
  })
})

void test('each pause and wait lasts as long as it should', () => {
  const waits = workflows.flatMap(([name, nodes]) =>
    nodes
      .filter((node) => ['sleep', 'waitFor', 'approval'].includes(node.flow ?? ''))
      .map((node) => [
        name + ': ' + String(node.stepNameExpr),
        [node.duration, node.everyExpr, node.timeoutExpr, node.expiryExpr]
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
    'generateReviewedDocument: Wait for the draft': '15s for 12h',
    'generateReviewedDocument: Wait for the review': '15s for 12h',
    'linkedinOutreach: Collect simultaneous approvals': '15s',
    'linkedinOutreach: Wait for the browser': '30s for 24h',
    'linkedinOutreach: Wait for the last approval': '2s for 5min',
    'linkedinOutreach: Wait for the people found': '15s for 12h',
    'linkedinOutreach: tpl,Wait for the message to ,item,message,id,': '15s for 12h',
    'linkedinOutreach: tpl,Wait for the replies for ,item,jobId,': '15s for 12h',
    'readInterviewTranscript: Wait for the reading': '15s for 12h',
    'refreshLetterPdf: Let consecutive autosaves settle': '1s',
    'researchCompany: Give the website an hour to recover': '1h',
    'reviewApplication: Review the prepared application': '7d',
    'reviewApplicationInbox: tpl,Wait for the decisions ,item,turn,': '30s for 12h',
    'suggestRules: Wait for the rules': '30s for 12h',
  })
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
