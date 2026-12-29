import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CaptureInput } from '../../src/schemas/forms/forms.schemas.js'
import {
  captureSubmissionForm,
  editSubmissionQuestion,
  listSubmissionQuestionTable,
  getSubmissionForm,
  listAnswerHistory,
  listApprovedFormEvidence,
  listSubmissionForms,
  QuestionHeaders,
  reviseSubmissionAnswer,
} from '../../src/job-applier/forms.js'
import type { GoogleSheetsGateway } from '../../src/job-applier/google-sheets.js'
import { digest, jobApplierPaths, writeJson, writePrivate } from '../../src/job-applier/storage.js'

function fixture() {
  const paths = jobApplierPaths(mkdtempSync(join(tmpdir(), 'form-catalog-test-')))
  writeJson(join(paths.opportunities, 'jobs.json'), {
    '42': {
      company: 'Example',
      title: 'Product role',
      url: 'https://linkedin.com/jobs/view/42/',
      versions: [],
    },
    '43': {
      company: 'Example',
      title: 'Another role',
      url: 'https://linkedin.com/jobs/view/43/',
      versions: [],
    },
  })
  const matrix: unknown[][] = [QuestionHeaders]
  const sheets: GoogleSheetsGateway = {
    async read() {
      return structuredClone(matrix)
    },
    async write(updates) {
      for (const { range, values } of updates) {
        const match = range.match(/Application Submission Questions'!A(\d+):O\d+$/)
        assert.ok(match, 'Writes exclusively to the canonical question table.')
        assert.equal(values[0].length, 15)
        matrix[Number(match[1]) - 1] = values[0]
      }
    },
  }
  const input = {
    url: 'https://example.org/careers/8675309123?token=secret-token#fragment',
    fields: [
      {
        label: 'Years of experience in product management',
        kind: 'number',
        required: true,
        value: 'SHOULD NOT ARCHIVE',
      },
      { label: '<script>Why this role?</script>', kind: 'textarea', required: false },
      {
        label: 'Voluntary disability self-identification',
        context: 'Equal opportunity',
        kind: 'radio',
        required: false,
        options: ['Yes', 'No', 'Decline to answer'],
      },
      { label: 'Contact email applicant@example.org', kind: 'email', required: true },
    ],
  }
  return {
    paths,
    sheets,
    input,
    matrix,
    cleanup: () => rmSync(paths.root, { recursive: true, force: true }),
  }
}

void test('deduplicates forms and questions across captures and saves one inert redacted archive', async (t) => {
  const f = fixture()
  t.after(f.cleanup)
  const data = CaptureInput.parse({ jobId: '42', capture: f.input })
  const result = await captureSubmissionForm(f.sheets, data, f.paths)
  const identical = await captureSubmissionForm(f.sheets, data, f.paths)
  const anotherJob = await captureSubmissionForm(f.sheets, { ...data, jobId: '43' }, f.paths)
  assert.equal(identical.formId, result.formId)
  assert.equal(anotherJob.formId, result.formId)
  assert.equal(identical.duplicate, true)
  assert.equal(result.formUrl, 'https://example.org/careers/8675309123')
  assert.equal(f.matrix.length, 5)
  assert.equal(
    readdirSync(join(f.paths.local, 'submission-forms')).filter((file) => file.endsWith('.html'))
      .length,
    1,
  )
  const snapshot = await getSubmissionForm(f.sheets, '43', result.formId, f.paths)
  assert.equal(snapshot.fieldCount, 4)
  assert.match(snapshot.html, /&lt;script&gt;/)
  assert.match(snapshot.html, /Decline to answer/)
  assert.match(snapshot.html, /form-action 'none'/)
  assert.doesNotMatch(snapshot.html, /SHOULD NOT ARCHIVE|applicant@example|secret-token|<script>/)
  assert.deepEqual(
    (await listSubmissionForms(f.sheets, '42')).map((form) => form.formId),
    [result.formId],
  )
})

void test('requires exact approval, reuses only applicable answers and excludes private evidence', async (t) => {
  const f = fixture()
  t.after(f.cleanup)
  const data = CaptureInput.parse({ jobId: '42', capture: f.input })
  const { formId } = await captureSubmissionForm(f.sheets, data, f.paths)
  await captureSubmissionForm(f.sheets, { ...data, jobId: '43' }, f.paths)
  const form = await getSubmissionForm(f.sheets, '42', formId, f.paths)
  const [professional, jobSpecific, privateField] = form.fields
  const generic = {
    jobId: '42',
    formId,
    questionId: professional.questionId,
    scope: 'global' as const,
  }
  assert.equal(professional.classification, 'professional')
  await assert.rejects(
    () => reviseSubmissionAnswer(f.sheets, { ...generic, action: 'approve', answer: '7' }, f.paths),
    /Save an answer/,
  )
  const draft = await reviseSubmissionAnswer(
    f.sheets,
    { ...generic, action: 'save', answer: '7' },
    f.paths,
  )
  assert.deepEqual(await listApprovedFormEvidence(f.sheets), [])
  await assert.rejects(
    () => reviseSubmissionAnswer(f.sheets, { ...generic, action: 'approve' }, f.paths),
    /changed/,
  )
  // A yes for any other text than the saved one is refused.
  await assert.rejects(
    () =>
      reviseSubmissionAnswer(
        f.sheets,
        { ...generic, action: 'approve', answer: '8', expectedAnswerId: draft.answerId },
        f.paths,
      ),
    /review that revision/,
  )
  const approved = await reviseSubmissionAnswer(
    f.sheets,
    { ...generic, action: 'approve', expectedAnswerId: draft.answerId },
    f.paths,
  )
  assert.equal(f.matrix[1][9], '7')
  assert.equal((await listApprovedFormEvidence(f.sheets))[0].answerId, approved.answerId)
  assert.equal((await listAnswerHistory(f.sheets, '42', formId, professional.questionId)).length, 2)
  assert.equal(
    (await getSubmissionForm(f.sheets, '43', formId, f.paths)).fields[0].suggestion?.answer,
    '7',
  )
  await assert.rejects(
    () =>
      reviseSubmissionAnswer(
        f.sheets,
        {
          ...generic,
          questionId: jobSpecific.questionId,
          action: 'save',
          answer: 'Specific answer',
        },
        f.paths,
      ),
    /per-job/,
  )
  const local = { ...generic, questionId: jobSpecific.questionId, scope: 'job' as const }
  const planned = await reviseSubmissionAnswer(
    f.sheets,
    { ...local, action: 'save', answer: 'Specific answer' },
    f.paths,
  )
  await reviseSubmissionAnswer(
    f.sheets,
    { ...local, action: 'approve', expectedAnswerId: planned.answerId },
    f.paths,
  )
  assert.equal(
    (await getSubmissionForm(f.sheets, '42', formId, f.paths)).fields[1].suggestion?.requiresReview,
    true,
  )
  assert.equal(
    (await getSubmissionForm(f.sheets, '43', formId, f.paths)).fields[1].suggestion,
    undefined,
  )
  assert.equal(f.matrix[2][9], '')
  await assert.rejects(
    () =>
      reviseSubmissionAnswer(
        f.sheets,
        {
          ...local,
          questionId: privateField.questionId,
          action: 'save',
          answer: 'Yes',
        },
        f.paths,
      ),
    /private/,
  )
  await reviseSubmissionAnswer(
    f.sheets,
    { ...generic, action: 'revoke', expectedAnswerId: approved.answerId },
    f.paths,
  )
  assert.equal(f.matrix[1][9], '')
  assert.deepEqual(await listApprovedFormEvidence(f.sheets), [])
})

void test('editing a question invalidates old approvals but retains the original form and stable ID', async (t) => {
  const f = fixture()
  t.after(f.cleanup)
  const data = CaptureInput.parse({ jobId: '42', capture: f.input })
  const { formId } = await captureSubmissionForm(f.sheets, data, f.paths)
  await captureSubmissionForm(f.sheets, { ...data, jobId: '43' }, f.paths)
  const original = await getSubmissionForm(f.sheets, '42', formId, f.paths)
  const [field] = original.fields
  const answer = { jobId: '42', formId, questionId: field.questionId, scope: 'global' as const }
  const saved = await reviseSubmissionAnswer(
    f.sheets,
    { ...answer, action: 'save', answer: '7' },
    f.paths,
  )
  const approved = await reviseSubmissionAnswer(
    f.sheets,
    {
      ...answer,
      action: 'approve',
      expectedAnswerId: saved.answerId,
    },
    f.paths,
  )
  const edit = await editSubmissionQuestion(
    f.sheets,
    {
      questionId: field.questionId,
      expectedQuestionVersion: field.questionVersion,
      text: 'Years of experience in product management for enterprise software',
    },
    f.paths,
  )
  assert.equal(edit.questionId, field.questionId)
  assert.equal(edit.invalidatedAnswers, 1)
  assert.notEqual(edit.questionVersion, field.questionVersion)
  assert.deepEqual(await listApprovedFormEvidence(f.sheets), [])
  await assert.rejects(
    () =>
      reviseSubmissionAnswer(
        f.sheets,
        {
          ...answer,
          action: 'approve',
          expectedAnswerId: approved.answerId,
          expectedQuestionVersion: field.questionVersion,
        },
        f.paths,
      ),
    /Question changed/,
  )
  await assert.rejects(
    () =>
      editSubmissionQuestion(
        f.sheets,
        {
          questionId: field.questionId,
          expectedQuestionVersion: field.questionVersion,
          text: 'Stale second edit',
        },
        f.paths,
      ),
    /Question changed/,
  )
  const recaptured = await captureSubmissionForm(f.sheets, data, f.paths)
  assert.equal(recaptured.formId, formId)
  const after = await getSubmissionForm(f.sheets, '42', formId, f.paths)
  assert.equal(after.html, original.html)
  assert.equal(after.fields[0].label, edit.question)
  assert.equal(after.fields[0].suggestion, undefined)
  const table = await listSubmissionQuestionTable(f.sheets, undefined, f.paths)
  assert.equal(table[0].title, 'Another role')
  assert.equal(table.filter((item) => item.questionId === field.questionId).length, 2)
  assert.equal(
    table.find((item) => item.questionId === field.questionId)?.observedQuestion,
    field.label,
  )
  assert.equal((await listAnswerHistory(f.sheets, '42', formId, field.questionId)).length, 2)
})

void test('maps approved residence without confusing citizenship, restores the map and honors revocation', async (t) => {
  const f = fixture()
  t.after(f.cleanup)
  const capture = async (jobId: string, fields: unknown[]) =>
    captureSubmissionForm(
      f.sheets,
      CaptureInput.parse({ jobId, capture: { url: 'https://example.org/' + jobId, fields } }),
      f.paths,
    )
  const field = { label: 'Home Country', kind: 'text', required: true }
  const source = await capture('42', [field])
  const [original] = (await getSubmissionForm(f.sheets, '42', source.formId, f.paths)).fields
  const base = {
    jobId: '42',
    formId: source.formId,
    questionId: original.questionId,
    scope: 'job' as const,
  }
  const draft = await reviseSubmissionAnswer(
    f.sheets,
    { ...base, action: 'save', answer: 'Germany' },
    f.paths,
  )
  const prompts = [
    {
      ...field,
      label: 'What is your country of residence:',
      kind: 'select',
      options: ['Germany', 'France'],
    },
    { ...field, label: 'Country of citizenship', matchedQuestionId: original.questionId },
    { ...field, label: 'Country of residence', kind: 'select', options: ['France', 'Italy'] },
  ]
  const pending = await capture('43', [field])
  assert.equal(
    (await getSubmissionForm(f.sheets, '43', pending.formId, f.paths)).fields[0].suggestion,
    undefined,
  )
  const approved = await reviseSubmissionAnswer(
    f.sheets,
    { ...base, action: 'approve', expectedAnswerId: draft.answerId },
    f.paths,
  )
  const target = await capture('43', prompts)
  const read = async () => (await getSubmissionForm(f.sheets, '43', target.formId, f.paths)).fields
  assert.deepEqual(
    (await read()).map((row) => row.suggestion?.answer),
    ['Germany', undefined, undefined],
  )
  assert.equal((await read())[0].suggestion?.sourceLabel, 'Home Country')
  assert.equal((await capture('43', prompts)).duplicate, true)
  assert.ok(JSON.stringify(f.matrix[2][13]).includes(approved.answerId))
  assert.equal((await read())[0].suggestion?.requiresReview, true)
  const occurrence = (await read())[0]
  const link = {
    jobId: '43',
    formId: target.formId,
    questionId: occurrence.questionId,
    scope: 'job' as const,
  }
  const acceptance = await reviseSubmissionAnswer(
    f.sheets,
    { ...link, action: 'save', answer: 'Germany' },
    f.paths,
  )
  const reused = await reviseSubmissionAnswer(
    f.sheets,
    { ...link, action: 'approve', expectedAnswerId: acceptance.answerId },
    f.paths,
  )
  assert.equal(reused.answerId, approved.answerId)
  assert.equal(reused.linkedQuestionId, original.questionId)
  assert.equal(reused.formId, target.formId)
  assert.deepEqual(JSON.parse(String(f.matrix[2][14] || '[]')), [])
  const row = async () =>
    (await listSubmissionQuestionTable(f.sheets, '43', f.paths)).find(
      (r) => r.fieldId === occurrence.fieldId,
    )!
  assert.equal((await row()).answer?.state, 'approved')
  assert.equal((await row()).observedQuestion, prompts[0].label)
  assert.deepEqual((await row()).options, ['Germany', 'France'])

  await reviseSubmissionAnswer(
    f.sheets,
    { ...base, expectedAnswerId: approved.answerId, action: 'revoke' },
    f.paths,
  )
  assert.equal((await read())[0].suggestion, undefined)
  assert.equal((await row()).answer, undefined)
})

void test('résumé-derived drafts suggest a saved fact on another form without approving a fill', async (t) => {
  const f = fixture()
  t.after(f.cleanup)
  const raw = JSON.stringify({ t1: 'Example City' })
  writePrivate(join(f.paths.local, 'cv-editor', 'template.html'), '<span data-field="t1"></span>')
  writePrivate(join(f.paths.local, 'cv-editor', 'draft.json'), raw)
  const capture = async (jobId: string, label: string) => {
    const data = CaptureInput.parse({
      jobId,
      capture: {
        url: 'https://example.org/' + jobId,
        fields: [{ label, kind: 'text', required: true }],
      },
    })
    const { formId } = await captureSubmissionForm(f.sheets, data, f.paths)
    return getSubmissionForm(f.sheets, jobId, formId, f.paths)
  }
  const first = await capture('42', 'Location')
  const base = {
    jobId: '42',
    formId: first.formId,
    questionId: first.fields[0].questionId,
    action: 'save' as const,
    scope: 'job' as const,
    answer: 'Example City',
  }
  const source = { region: 'eu' as const, fields: ['t1'], version: digest(raw) }
  await assert.rejects(
    reviseSubmissionAnswer(
      f.sheets,
      { ...base, resumeSource: { ...source, version: digest('outdated') } },
      f.paths,
    ),
  )
  const saved = await reviseSubmissionAnswer(f.sheets, { ...base, resumeSource: source }, f.paths)
  assert.equal(saved.state, 'draft')
  const second = await capture('43', 'Current location')
  assert.equal(second.fields[0].suggestion?.answer, 'Example City')
  assert.equal(second.fields[0].suggestion?.requiresReview, true)
  assert.equal((await listSubmissionQuestionTable(f.sheets, '43', f.paths))[0].answer, undefined)
  await reviseSubmissionAnswer(
    f.sheets,
    { ...base, answer: 'Change', expectedAnswerId: saved.answerId },
    f.paths,
  )
  assert.equal(
    (await getSubmissionForm(f.sheets, '43', second.formId, f.paths)).fields[0].suggestion,
    undefined,
  )
})
