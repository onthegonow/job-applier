import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { InMemoryWorkflowService } from '@pikku/core/services/in-memory-workflow'
import { pikkuServices } from '#pikku/setup'
import '../../.pikku/pikku-bootstrap.gen.js'

// Pikku runs the graphs compiled from the real workflows. Only the functions their steps call are
// stand-ins.
async function setup(t: TestContext, startFails: boolean) {
  const workflows = new InMemoryWorkflowService()
  const quiet = () => {}
  await pikkuServices(async () => ({}))(
    {} as never,
    {
      logger: { info: quiet, warn: quiet, error: quiet, debug: quiet, trace: quiet },
      workflowService: workflows,
    } as never,
  )
  const called: string[] = []
  const results: Record<string, unknown> = {
    archiveCapturedJobs: { jobIds: ['42'] },
    indexApplicationRecords: {
      pending: [{ companyId: 'a'.repeat(64), idempotencyKey: 'b'.repeat(64) }],
    },
    startCompanyResearch: { started: true },
    planDiscoveryTracker: { writes: 2, sorts: 1 },
  }
  const rpc = {
    rpcWithWire: async (name: string) => {
      called.push(name)
      if (startFails && name === 'startCompanyResearch') throw new Error('Lookup did not start')
      return results[name]
    },
  }
  // Skip the real pauses between attempts.
  t.mock.method(globalThis, 'setTimeout', (run: () => void) => setImmediate(run))
  const start = (runId: string, currentIds?: string[]) =>
    workflows.startWorkflow(
      'discoverOpportunities',
      { batchId: 'batch', currentIds },
      { type: 'internal' },
      rpc as never,
      { inline: true, runId },
    )
  return { workflows, called, results, start }
}

void test('a lookup that cannot start fails the discovery run but not its tracker proposal', async (t) => {
  const { workflows, called, start } = await setup(t, true)
  await assert.rejects(start('failed-start', ['42']), /Lookup did not start/)
  const history = await workflows.getRunHistory('failed-start')
  const step = (name: string) => history.find((entry) => entry.stepName === name)
  assert.equal(step('Prepare tracker proposal')?.status, 'succeeded')
  assert.deepEqual(step('Prepare tracker proposal')?.result, { writes: 2, sorts: 1 })
  assert.equal(step('Link archived jobs to companies')?.status, 'failed')
  assert.equal((await workflows.getRun('failed-start'))?.status, 'failed')
  // Starting it is tried again twice.
  assert.equal(called.filter((name) => name === 'startCompanyResearch').length, 3)
})

void test('the discovery result says whether a tracker proposal was made', async (t) => {
  const { workflows, called, results, start } = await setup(t, false)
  results.indexApplicationRecords = { pending: [] }
  await start('with-ids', ['42'])
  assert.deepEqual((await workflows.getRun('with-ids'))?.output, {
    jobIds: ['42'],
    trackerPlanned: true,
  })
  called.length = 0
  await start('without-ids')
  assert.deepEqual((await workflows.getRun('without-ids'))?.output, {
    jobIds: ['42'],
    trackerPlanned: false,
  })
  assert.ok(!called.includes('planDiscoveryTracker'))
})
