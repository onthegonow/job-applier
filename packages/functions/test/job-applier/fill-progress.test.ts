import { browserIssue, steeringReplies } from '../../src/job-applier/codex-client.js'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { CaptureInput } from '../../src/functions/forms/forms.schemas.js'
import {
  idleSeconds,
  pendingField,
  recordField,
  startProgress,
  verifiedPage,
} from '../../src/job-applier/fill-progress.js'
import { planFields } from '../../src/job-applier/fill-fields.js'
import { jobApplierPaths } from '../../src/job-applier/storage.js'
import { JobState } from '../../src/job-applier/tracker.schemas.js'
const fixture = JSON.parse(
  readFileSync(new URL('./fixtures/rematiq-page-one.json', import.meta.url), 'utf8'),
)
const { fields } = CaptureInput.parse({ jobId: '42', capture: fixture }).capture
const all = fields.slice(1).map((_, i) => i + 2)
const required = fields.flatMap((f, i) => (f.required ? [i + 1] : []))

void test('Rematiq page one includes all 14 controls, two attachments, location lookup and distinct yes/no groups', async () => {
  assert.equal(fields.length, 14)
  assert.deepEqual(
    fields.map((f) => f.kind),
    [
      'file',
      'text',
      'email',
      'file',
      'file',
      'select',
      'checkbox',
      'radio',
      'radio',
      'url',
      'text',
      'text',
      'radio',
      'radio',
    ],
  )
  const page = {
    fields: fields.map((f, i) => ({ ...f, fieldId: String(i), acceptsLetter: i === 4 })),
  } as Parameters<typeof planFields>[0]
  const work = {
    answers: page.fields
      .filter((f) => f.kind !== 'file' && f.label !== 'Privacy Policy')
      .map((f) => ({ fieldId: f.fieldId, kind: f.kind, answer: 'example' })),
  } as Parameters<typeof planFields>[1]
  const job = JobState.parse({
    completed: ['resume', 'letter'],
    status: 'New',
    applied: '',
    selected: true,
    notes: '',
    lead: '',
    profile: '',
    message: '',
    requests: [],
    lastAction: '',
  })
  const plan = planFields(page, work, job, jobApplierPaths())
  assert.deepEqual([...plan.keys()], all)
  assert.equal(((await plan.get(14)!()) as { answer: string }).answer, 'Yes')
  page.fields[13].context += ' For marketing and future opportunities.'
  assert.equal(planFields(page, work, job, jobApplierPaths()).has(14), false)
  job.completed = []
  const unchecked = planFields(page, work, job, jobApplierPaths())
  assert.ok(!unchecked.has(4) && !unchecked.has(5))
})
void test('progress warns at 30s and a verified field advances only once', () => {
  const p = startProgress(all, 0)
  assert.equal(idleSeconds(p, 29999), 29)
  assert.equal(idleSeconds(p, 30000), 30)
  recordField(p, { number: 2, state: 'error', issue: 'interactionLimit' }, 31000)
  assert.equal(idleSeconds(p, 32000), 1)
  assert.equal(pendingField(p)?.state, 'retrying')
  assert.equal(pendingField(p)?.number, 2)
  recordField(p, { number: 2, state: 'existing' })
  assert.throws(() => recordField(p, { number: 2, state: 'filled' }))
  assert.equal(verifiedPage(p, required, 'submit', true), false)
  for (const number of all.slice(1)) recordField(p, { number, state: 'filled' })
  assert.equal(verifiedPage(p, required, 'submit', true), true)
  assert.equal(verifiedPage(p, required, 'unknown', true), false)
  assert.equal(verifiedPage(p, [...required, 99], 'submit', true), false)
  assert.equal(verifiedPage(p, required, 'submit', false), false)
})
void test('three unsuccessful attempts leave an error and allow the remaining fields to continue', () => {
  const p = startProgress([4, 5])
  for (let i = 0; i < 3; i++) recordField(p, { number: 4, state: 'error', issue: 'upload' })
  assert.equal(p.fields[0].state, 'error')
  assert.equal(pendingField(p)?.number, 5)
  recordField(p, { number: 5, state: 'filled' })
  assert.equal(verifiedPage(p, [4], 'next', true), false)
})

void test('file URL permission is distinct from an interaction limit, generic permission failure, or help text on a page', () => {
  const message = 'To enable file upload, enable "Allow access to file URLs."'
  assert.equal(browserIssue({ status: 'failed', error: { message } }), 'fileAccess')
  assert.equal(
    browserIssue({
      status: 'completed',
      result: { isError: true, content: [{ type: 'text', text: message }] },
    }),
    'fileAccess',
  )
  assert.equal(
    browserIssue({ status: 'completed', result: { content: [{ type: 'text', text: message }] } }),
    undefined,
  )
  assert.equal(
    browserIssue({ status: 'failed', error: { message: 'permission denied' } }),
    'browser',
  )
  assert.equal(
    browserIssue({
      status: 'failed',
      error: { message: 'input_required did not complete within 10 MRTR rounds' },
    }),
    'interactionLimit',
  )
  const p = startProgress([4, 6])
  p.fields[0].issue = 'fileAccess'
  recordField(p, { number: 4, state: 'error', issue: 'upload' })
  assert.equal(p.fields[0].issue, 'fileAccess')
  assert.equal(p.fields[0].state, 'error')
  assert.equal(pendingField(p)?.number, 6)
  assert.equal(verifiedPage(p, [4], 'submit', true), false)
})

void test('the 30s diagnostic reply does not terminate a fill as an unauthorized tool call', () => {
  const replies = steeringReplies()
  replies.add(4)
  assert.equal(replies.consume(4, 'mcpServer/elicitation/request'), false)
  assert.equal(replies.consume(5), false)
  assert.equal(replies.consume(4), true)
  assert.equal(replies.consume(4), false)
})
