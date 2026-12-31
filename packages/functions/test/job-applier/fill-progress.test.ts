import { browserIssue, steeringReplies } from '../../src/job-applier/codex-client.js'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { CaptureInput } from '../../src/schemas/forms/forms.schemas.js'
import {
  idleSeconds,
  pendingField,
  recordField,
  startProgress,
  verifiedPage,
} from '../../src/job-applier/fill-progress.js'
import { planFields, withheldDocument } from '../../src/job-applier/fill-fields.js'
import { jobApplierPaths } from '../../src/job-applier/storage.js'
import { privacyAnswer } from '../../src/job-applier/privacy-terms.js'
const fixture = JSON.parse(
  readFileSync(new URL('./fixtures/screening-page-one.json', import.meta.url), 'utf8'),
)
const { fields } = CaptureInput.parse({ jobId: '42', capture: fixture }).capture
const all = fields.slice(1).map((_, i) => i + 2)
const required = fields.flatMap((f, i) => (f.required ? [i + 1] : []))

void test('A screening page includes all 14 controls, two attachments, location lookup and distinct yes/no groups', async () => {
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
      .filter((f) => f.kind !== 'file')
      .map((f) => ({ fieldId: f.fieldId, kind: f.kind, answer: 'example' })),
  } as Parameters<typeof planFields>[1]
  const documents = { resume: 'ready', letter: 'ready' } as Parameters<typeof planFields>[2]
  const plan = planFields(page, work, documents, jobApplierPaths())
  assert.deepEqual([...plan.keys()], all)
  // Nothing is answered that has no approved answer, whatever its label says.
  work.answers.pop()
  assert.equal(planFields(page, work, documents, jobApplierPaths()).has(14), false)
  // A document that is not approved as it is now is left out, and the person hears why.
  assert.equal(withheldDocument(page, documents), undefined)
  documents.letter = 'none'
  assert.equal(withheldDocument(page, documents), undefined)
  documents.letter = 'unapproved'
  assert.equal(withheldDocument(page, documents), 'documentUnapproved')
  documents.resume = 'changed'
  assert.equal(withheldDocument(page, documents), 'documentChanged')
  const without = planFields(page, work, documents, jobApplierPaths())
  assert.ok(!without.has(4) && !without.has(5))
})
void test('the standing consent answers privacy and data storage questions only', () => {
  const ask = (label: string, options = ['Yes', 'No'], context = '', kind = 'select') =>
    privacyAnswer({ label, context, options, kind, level: 'job-specific' } as Parameters<
      typeof privacyAnswer
    >[0])
  for (const label of [
    'Privacy Policy',
    'I have read Zorblatt’s Candidates Privacy Policy.',
    'Do you consent to the processing of your personal data for recruitment?',
    'May we keep your application on file for up to 720 days for future roles?',
    'I agree to the terms of the privacy policy',
    'Ich stimme der Verarbeitung meiner personenbezogenen Daten zu',
  ])
    assert.equal(ask(label), 'Yes', label)
  assert.equal(
    ask('Consent', ['I agree', 'I disagree'], 'We store your data for a year.'),
    'I agree',
  )
  assert.deepEqual(ask('I have read the privacy notice', [], '', 'checkbox'), ['Yes'])
  assert.equal(ask('I have read the policy, and Zorblatt keeps your data', ['Yes']), 'Yes')
  for (const label of [
    'I agree to the Terms and Privacy Policy',
    'I accept the privacy policy and the terms',
    'I agree to the terms of service and the privacy policy',
    'I consent to my data being used for marketing',
    'I agree that you store my data and to receive news by email',
    'I consent to sharing my data with your clients',
    'I consent to my data being shared with third parties',
    'I have read the privacy policy and consent to a background check',
    'I have read the privacy policy and certify that my answers are true',
    'I accept the privacy policy and agree to arbitration',
    'I accept the privacy policy and the employment agreement',
    'I agree to the privacy policy and to submit my application',
    'I consent to you processing my health data',
    'I do not consent to the processing of my data',
    'Do you object to us storing your data?',
    'Do you have experience with data protection policies?',
    'How did you apply data privacy policies?',
    'Are you allowed to work in Germany?',
  ])
    assert.equal(ask(label), undefined, label)
  // What stands beside the question counts too, and so do its choices.
  assert.equal(ask('Privacy Policy', ['Yes', 'No'], 'It covers our newsletter.'), undefined)
  assert.equal(ask('Privacy Policy', ['Yes', 'Yes, and send me job alerts']), undefined)
  // No clear yes, or more than one.
  assert.equal(ask('Privacy Policy', ['Yes, for this role', 'Yes, for all roles']), undefined)
  assert.equal(ask('Privacy Policy', ['See website', 'No']), undefined)
  assert.equal(ask('Privacy Policy', [], '', 'radio'), undefined)
  assert.equal(ask('Privacy Policy', [], '', 'text'), undefined)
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
