import assert from 'node:assert/strict'
import { test } from 'node:test'
import { pikkuState } from '@pikku/core/state'
import { sql } from 'kysely'
import { localApp, until } from '../lib/fixtures/local-app.js'

// The two steps of generateReviewedDocument before the assistant could be chosen.
const step = (name: string, rpcName: string, input: unknown[], more: object) => ({
  nodeId: name,
  rpcName,
  stepNameExpr: name,
  inputExpr: input,
  options: { retries: 1, retryDelay: '5s' },
  ...more,
})
const graph = {
  name: 'generateReviewedDocument',
  pikkuFuncId: 'generateReviewedDocument',
  source: 'dsl',
  auth: false,
  nodes: {
    Generate: step('Generate', 'generateDocument', ['data'], {
      next: 'Review and amend',
      outputVar: 'draft',
    }),
    'Review and amend': step('Review and amend', 'reviewAndAmendDocument', ['step', 'draft'], {
      returns: true,
    }),
  },
  entryNodeIds: ['Generate'],
  graphHash: 'before-choice',
  deterministic: true,
}

const input = {
  id: '42',
  region: 'EU',
  document: 'resume',
  version: 'v',
  contextHash: 'context',
  sourceHash: 'archive',
  company: 'Example',
  title: 'Product lead',
  name: 'Alex',
  resume: 'Synthetic.',
  description: 'Synthetic.',
  profileFacts: [],
  companyInfo: '',
  requirements: [],
  sections: [],
  years: '12',
  source: 'source',
  notes: '',
  editable: [],
  lines: [],
}

void test('a document run saved before the assistant choice still finishes its own steps', async (t) => {
  const host = await localApp(t, { synthetic: true })
  const functions = pikkuState(null, 'function', 'functions')
  const called: unknown[] = []
  for (const name of ['generateDocument', 'reviewAndAmendDocument']) {
    const target = functions.get(name) as unknown as Record<string, unknown>
    assert.ok(target, name + ' is still callable')
    const { func } = target
    t.after(() => Object.assign(target, { func }))
    target.func = (_: unknown, data: object) => {
      called.push(name)
      return Promise.resolve({ ...data, text: 'Draft', changes: [] })
    }
  }
  await sql`insert into workflow_versions(workflow_name,graph_hash,graph,source)
    values('generateReviewedDocument','before-choice',${JSON.stringify(graph)},'dsl')`.execute(
    host.db,
  )
  await sql`insert into workflow_runs(workflow_run_id,workflow,status,input,graph_hash,inline,wire,created_at,updated_at)
    values('old-run','generateReviewedDocument','running',${JSON.stringify(input)},'before-choice',0,'{}','2026-01-01T00:00:00.000Z','2026-01-01T00:00:00.000Z')`.execute(
    host.db,
  )
  await host.start()
  await until('the old run to end', async () => {
    const run = await host.runs.getRun('old-run')
    return run?.status === 'completed' || run?.status === 'failed'
  })
  assert.equal((await host.runs.getRun('old-run'))!.status, 'completed', host.output())
  assert.deepEqual(called, ['generateDocument', 'reviewAndAmendDocument'])
})
