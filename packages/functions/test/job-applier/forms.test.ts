import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { matchPrompt } from '../../src/job-applier/answer-fill.js'
import { chooseAnswer, type Revision, type Target } from '../../src/job-applier/answer-match.js'
import { localSheetStore } from '../../src/job-applier/local-sheet-store.js'
import { claudeApp } from '../../src/providers/adapters/apps.js'
import { setMachineForTests } from '../../src/providers/detect.js'
import { setProviderForTests } from '../../src/providers/registry.js'
import { until } from '../lib/fixtures/until.js'
import { fakeProvider } from '../providers/fake-provider.js'
import { app, mac } from '../providers/setup-machine.test.js'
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
  savedAnswersFor,
  saveQuestionMatches,
} from '../../src/job-applier/forms.js'
import type { GoogleSheetsGateway } from '../../src/job-applier/google-sheets.js'
import { digest, jobApplierPaths, writeJson, writePrivate } from '../../src/job-applier/storage.js'

function fixture() {
  const paths = jobApplierPaths(mkdtempSync(join(tmpdir(), 'form-catalog-test-')))
  writeJson(join(paths.opportunities, 'jobs.json'), {
    '42': {
      company: 'Example',
      title: 'Product role',
      location: 'Berlin, Germany',
      url: 'https://linkedin.com/jobs/view/42/',
      versions: [],
    },
    '43': {
      company: 'Example',
      title: 'Another role',
      location: 'Hamburg, Germany',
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
    { ...field, label: 'Country of citizenship' },
    { ...field, label: 'Country of residence', kind: 'select', options: ['France', 'Italy'] },
  ]
  const pending = await capture('43', [field])
  const early = (await getSubmissionForm(f.sheets, '43', pending.formId, f.paths)).fields[0]
  assert.deepEqual([early.suggestion?.from, early.suggestion?.answer], ['draft', 'Germany'])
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
  assert.ok(JSON.stringify(f.matrix[2][13]).includes(approved.answerId))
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
  const later = (await getSubmissionForm(f.sheets, '43', second.formId, f.paths)).fields[0]
  assert.deepEqual([later.suggestion?.from, later.suggestion?.answer], ['draft', 'Change'])
})

void test('an earlier answer goes only where the same is asked under the same rules', () => {
  type Place = { company?: string; client?: string; location?: string }
  const berlin = { company: 'Zorblatt GmbH', location: 'Berlin, Germany' }
  const asked = (jobId: string, label: string, place: Place = berlin): Target => ({
    ...{ id: label + jobId, label, context: '', kind: 'text', level: 'job-specific', options: [] },
    ...{ jobId, company: 'Quillfeather', location: '', ...place },
  })
  /** What `to` gets from one approved answer to `from`, when the assistant says they are the same. */
  const reused = (from: string, to: string, here?: Place, there?: Place, scope = 'job') => {
    const source = asked('1', from, here)
    const revision = { state: 'approved', scope, sourceJobId: '1', answer: 'Yes' }
    const sources = [{ asked: source, revision: { ...revision, changedAt: '1' } as Revision }]
    const target = asked('2', to, there)
    // Kept for every application means for this very question.
    if (scope === 'global') target.id = source.id
    return !!chooseAnswer(target, sources, {}, source.id)
  }
  const other = { company: 'Quillfeather', location: 'Munich, Germany' }
  const abroad = { company: 'Quillfeather', location: 'Austin, TX' }
  const same = (label: string, there = other) => reused(label, label, berlin, there)
  for (const label of [
    'Which languages do you speak?',
    'Current company',
    'How did you hear about this role?',
    'What are your salary expectations?',
    'When could you start work?',
    'Are you authorized to work in this country?',
    'Do you need visa sponsorship?',
    'Would you relocate for this job?',
  ])
    assert.equal(same(label), true, label)
  for (const label of [
    'Are you authorized to work in this country?',
    'Do you need visa sponsorship?',
    'Would you relocate for this job?',
    'What is your country of residence?',
    'What are your salary expectations?',
    'What is your notice period?',
  ])
    assert.equal(same(label, abroad), false, label + ' abroad')
  // The person can keep an answer for every application. What a country decides stays in it.
  const kept = (label: string, there: Place) => reused(label, label, berlin, there, 'global')
  const unknown = { company: 'Quillfeather', location: '' }
  for (const label of ['What is your country of residence?', 'Why are you a good fit?'])
    assert.equal(kept(label, abroad), true, label + ' kept')
  for (const label of [
    'Are you authorized to work in this country?',
    'Do you have a work permit?',
    'Do you need visa sponsorship?',
    'Would you relocate for this job?',
    'What are your salary expectations?',
    'What is your notice period?',
  ])
    assert.deepEqual(
      [other, abroad, unknown].map((there) => kept(label, there)),
      [true, false, false],
      label + ' kept',
    )
  assert.equal(same('Do you need visa sponsorship?', unknown), false)
  // The country a question names counts, wherever the job is.
  assert.equal(same('Are you allowed to work in Germany?', abroad), true)
  for (const label of [
    'Have you ever worked for us?',
    'Have you previously been employed by Zorblatt?',
    'Why do you want to work here?',
    'What excites you about our mission?',
    'Why are you a good fit?',
    'I consent to the processing of my data',
    'Do you agree to the terms of use?',
    'Are you Hispanic or Latino?',
    'What is your age range?',
  ])
    assert.equal(same(label), false, label)
  const sameEmployer = { company: 'Zorblatt', location: 'Berlin, Germany' }
  assert.equal(same('Have you ever worked for us?', sameEmployer), true)
  assert.equal(same('Why are you interested in this role?', sameEmployer), false)
  // An agency posts for many clients. Each is an employer of its own, and the agency stays one.
  const clients = ['Plumb', 'Plumb', 'Quince', ''].map((client) => ({ ...sameEmployer, client }))
  const why = 'Why do you want to work here?'
  const past = 'Have you ever worked for us?'
  assert.deepEqual(
    clients
      .slice(1)
      .map((there) => [why, past].map((label) => reused(label, label, clients[0], there))),
    [
      [true, true],
      [false, true],
      [false, true],
    ],
  )
  for (const [one, two] of [
    ['Country of residence', 'Country of citizenship'],
    ['Are you authorized to work here?', 'Do you require sponsorship to work here?'],
    ['Current salary', 'Expected salary'],
  ])
    assert.equal(reused(one, two, berlin, other), false, one + ' / ' + two)
})

void test('fills a form from approved answers, the résumé and drafts, and says where each is from', async (t) => {
  const f = fixture()
  t.after(f.cleanup)
  writePrivate(
    join(f.paths.local, 'cv-editor/template.html'),
    '<main class="page"><header><h1><span data-field="t1"></span></h1><p><a href="mailto:"><span data-field="t2"></span></a> | <span data-field="t3"></span> | <a href="https://"><span data-field="t4"></span></a></p></header></main>',
  )
  const header = {
    ...{ t1: 'Sam van Example', t2: 'sam@example.org', t3: 'Berlin, Germany' },
    t4: 'linkedin.com/in/sam-example',
  }
  writePrivate(join(f.paths.local, 'cv-editor/draft.json'), JSON.stringify(header))
  writeJson(join(f.paths.opportunities, 'jobs.json'), {
    '41': { company: 'Quillfeather', title: 'Lead', location: 'Berlin, Germany', versions: [] },
    '42': { company: 'Zorblatt', title: 'Lead', location: 'Berlin, Germany', versions: [] },
    '43': { company: 'Birchline', title: 'Lead', location: 'Berlin, Germany', versions: [] },
  })
  const capture = async (jobId: string, labels: string[], more = {}) => {
    const fields = labels.map((label) => ({ label, kind: 'text', required: false, ...more }))
    const url = 'https://example.org/' + jobId
    const data = CaptureInput.parse({ jobId, capture: { url, fields } })
    const { formId } = await captureSubmissionForm(f.sheets, data, f.paths)
    return () => getSubmissionForm(f.sheets, jobId, formId, f.paths)
  }
  const give = async (
    jobId: string,
    { formId, fields }: Awaited<ReturnType<typeof getSubmissionForm>>,
    label: string,
    answer: string | undefined,
    ...actions: ('save' | 'approve' | 'revoke')[]
  ) => {
    const { questionId } = fields.find((field) => field.label === label)!
    let expectedAnswerId: string | undefined
    for (const action of actions) {
      const about = { jobId, formId, questionId, scope: 'job' as const, action, expectedAnswerId }
      const given = action === 'save' ? { ...about, answer } : about
      expectedAnswerId = (await reviseSubmissionAnswer(f.sheets, given, f.paths)).answerId
      // Newest goes by the clock.
      await new Promise((resolve) => setTimeout(resolve, 2))
    }
  }
  const questions = [
    'Notice period in weeks',
    'What tools do you use?',
    'Your phone number',
    'Cover letter',
  ]
  const first = await (await capture('41', questions))()
  const second = await (await capture('42', questions))()
  await give('41', first, questions[0], '4', 'save', 'approve')
  await give('42', second, questions[0], '6', 'save', 'approve')
  await give('41', first, questions[1], 'A hammer', 'save')
  await give('42', second, questions[1], 'A saw', 'save')
  await give('41', first, questions[2], '+1 555 0100', 'save', 'approve')
  await give('41', first, questions[3], 'Dear team', 'save', 'approve')

  const labels = [
    ...questions,
    ...['Given name', 'Surname', 'E-mail address', 'LinkedIn profile URL', 'City'],
    ...['Which equipment are you used to?', 'Gender', 'Why Birchline?'],
  ]
  const read = await capture('43', labels)
  const found = async () =>
    Object.fromEntries(
      (await read()).fields.flatMap(({ label, suggestion: s }) =>
        s ? [[label, [s.from, s.company, s.answer, s.look].join(' | ')]] : [],
      ),
    )
  const filled = {
    'Notice period in weeks': 'approved | Zorblatt | 6 | differs',
    'What tools do you use?': 'draft | Zorblatt | A saw | ',
    'Your phone number': 'approved | Quillfeather | +1 555 0100 | ',
    'Given name': 'resume |  | Sam | name',
    Surname: 'resume |  | van Example | name',
    'E-mail address': 'resume |  | sam@example.org | ',
    'LinkedIn profile URL': 'resume |  | https://linkedin.com/in/sam-example | ',
    City: 'resume |  | Berlin | ',
  }
  assert.deepEqual(await found(), filled)

  // The assistant gets the words of the questions that are left, and never an answer.
  const asked = await savedAnswersFor(f.sheets, '43', f.paths)
  assert.deepEqual([asked.filled, asked.open], [8, 2])
  assert.deepEqual(
    asked.fields.map(({ label }) => label),
    ['Which equipment are you used to?', 'Why Birchline?'],
  )
  assert.doesNotMatch(matchPrompt(asked), /hammer|saw|0100|sam@|"6"|Dear team/)
  const tools = asked.saved.find(({ label }) => label === questions[1])!.id
  const matches = [
    ...asked.fields.map(({ id }) => ({ field: id, question: tools })),
    { field: 'unknown', question: tools },
    { field: asked.fields[0].id, question: '' },
  ]
  const saved = await saveQuestionMatches(f.sheets, '43', matches, f.paths)
  assert.deepEqual(saved, { filled: 9, open: 1 })
  const all = { ...filled, 'Which equipment are you used to?': 'draft | Zorblatt | A saw | ' }
  assert.deepEqual(await found(), all)

  // What the person decided for this job stays, also when they took it back.
  const form = await read()
  await give('43', form, 'Given name', 'Samuel', 'save')
  await give('43', form, 'Your phone number', '+1 555 0100', 'save', 'approve', 'revoke')
  const { 'Given name': _name, 'Your phone number': _phone, ...rest } = all
  assert.deepEqual(await found(), rest)
  assert.deepEqual(await saveQuestionMatches(f.sheets, '43', matches, f.paths), {
    filled: 7,
    open: 1,
  })
  // An answer that was taken over stays when the one it came from is edited.
  await give('43', form, questions[0], '6', 'save', 'approve')
  const { questionId } = second.fields[0]
  const about = { jobId: '42', formId: second.formId, questionId, scope: 'job' as const }
  const history = await listAnswerHistory(f.sheets, '42', second.formId, questionId)
  const expectedAnswerId = history.find(({ sourceJobId }) => sourceJobId === '42')!.answerId
  await reviseSubmissionAnswer(
    f.sheets,
    { ...about, action: 'save', answer: '8', expectedAnswerId },
    f.paths,
  )
  assert.match((await found())[questions[0]], /^approved \| Birchline \| 6/)
})

void test('a run fills what the assistant matches, and keeps the rest when it cannot answer', async (t) => {
  const { root } = mac(t, { claude: true })
  const { db, run, workflows } = await app(t)
  setMachineForTests({ env: {}, home: root, exists: (path) => path === claudeApp.paths[0] })
  t.after(() => setMachineForTests(null))
  t.after(() => setProviderForTests(null))
  const paths = jobApplierPaths()
  const job = { title: 'Lead', url: '', location: 'Berlin, Germany', versions: [] }
  writeJson(join(paths.opportunities, 'jobs.json'), {
    '41': { ...job, company: 'Quillfeather' },
    '43': { ...job, company: 'Birchline' },
  })
  const store = localSheetStore(db)
  const capture = (jobId: string, ...labels: string[]) => {
    const fields = labels.map((label) => ({ label, kind: 'text', required: false }))
    const data = { jobId, capture: { url: 'https://example.org/' + jobId, fields } }
    return captureSubmissionForm(store, CaptureInput.parse(data), paths)
  }
  await assert.rejects(run('startAnswerFill', { jobId: '43' }), /Capture the questions/)
  const { formId } = await capture('41', 'What tools do you use?', 'Notice period in weeks')
  const { fields } = await getSubmissionForm(store, '41', formId, paths)
  for (const [i, answer] of ['A saw', '6'].entries()) {
    const about = { jobId: '41', formId, questionId: fields[i].questionId, scope: 'job' as const }
    await reviseSubmissionAnswer(store, { ...about, action: 'save', answer }, paths)
  }
  await capture('43', 'Which equipment are you used to?', 'Notice period in weeks')
  const asked = await savedAnswersFor(store, '43', paths)
  const tools = asked.saved.find(({ label }) => label.includes('tools'))!
  const matches = [{ field: asked.fields[0].id, question: tools.id }]
  const provider = fakeProvider([
    { error: { code: 'quota', message: 'Used up.', effects: 'none' } },
    { answer: JSON.stringify({ matches }) },
  ])
  setProviderForTests(provider)
  type View = { run: { state: string; filled: number; open: number } }
  const fill = async () => {
    await run('startAnswerFill', { jobId: '43' })
    const view = await until('the end of the run', async () => {
      const now = (await run('readAnswerFill', { jobId: '43' })) as View
      return now.run.state !== 'running' && now.run
    })
    return [view.state, view.filled, view.open]
  }
  assert.deepEqual(await fill(), ['failed', 1, 1])
  assert.deepEqual(await fill(), ['done', 2, 0])
  // With nothing left to compare, nobody is asked.
  assert.deepEqual(await fill(), ['done', 2, 0])
  assert.equal(provider.calls.length, 2)
  const runs = await workflows.listRuns({ workflowName: 'fillSavedAnswers' })
  assert.equal(runs.length, 3)
  assert.doesNotMatch(JSON.stringify(runs), /A saw/)
})
