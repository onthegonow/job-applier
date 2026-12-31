// Forms and answers: one page with 17 questions, as application sites show them. Some labels are
// missing or very long, and some options are empty.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Kysely } from 'kysely'
import { z } from 'zod'
import type { DB } from '#job-db/schema.gen.js'
import { CaptureInput } from '../../../../src/schemas/forms/forms.schemas.js'
import {
  captureSubmissionForm,
  getSubmissionForm,
  listSubmissionForms,
  reviseSubmissionAnswer,
} from '../../../../src/job-applier/forms.js'
import { localSheetStore } from '../../../../src/job-applier/local-sheet-store.js'
import { jobApplierPaths } from '../../../../src/job-applier/storage.js'
import { jobIds } from './applications.js'

const consent = 'I have read the synthetic notice about how my data is kept and for how long. '
export const formUrl = 'https://jobs.example.org/apply/synthetic'
export const formFields = [
  { label: 'First name', kind: 'text', required: true },
  { label: 'Last name', kind: 'text', required: true },
  { label: 'Email', kind: 'email', required: true },
  { label: 'Phone', kind: 'tel', required: false },
  { label: 'Résumé/CV', kind: 'file', required: true },
  { label: 'Cover letter', kind: 'file', required: false },
  { label: 'Years of experience', kind: 'number', required: true },
  { label: 'Why this role?', kind: 'textarea', required: true, context: 'Up to 200 words. ' },
  { label: 'Do you need a visa?', kind: 'radio', required: true, options: ['Yes', 'No'] },
  { label: 'Country', kind: 'select', required: true, options: ['', 'Germany', 'France'] },
  { label: 'Earliest start', kind: 'text', required: false },
  { label: 'Salary expectation', kind: 'text', required: true },
  { label: 'Gender', kind: 'select', required: false, options: ['Prefer not to say', 'Other'] },
  { label: '', kind: 'text', required: false },
  { label: consent, kind: 'checkbox', required: true, context: consent.repeat(3) },
  { label: 'Wie haben Sie von uns gehört?', kind: 'select', required: false, options: ['Freunde'] },
  { label: 'Portfolio', kind: 'url', required: false },
]

/** What an employer asks about privacy only, and the yes that each one takes. */
export const privacyAnswers: Record<string, string> = {
  'I have read the synthetic Candidates Privacy Policy.': 'Yes',
  'Do you consent to Zorblatt Tools retaining your data for consideration for future employment opportunities for up to 720 days?':
    'Yes, I consent.',
}
const [policy, retention] = Object.keys(privacyAnswers)

/** A page of the same questions without the ones that only the person can answer, but for one. */
export const plannerForm = {
  url: 'https://jobs.example.org/apply/planner',
  fields: [
    ...formFields.filter(({ label }) =>
      /^(Years|Why|Do you need|Country|Salary|Gender)/.test(label),
    ),
    { label: 'How did you hear about us?', kind: 'text', required: false },
    { label: policy, kind: 'select', required: true, options: ['Yes'] },
    {
      label: retention,
      kind: 'select',
      required: true,
      options: ['Yes, I consent.', 'No, I do not consent.'],
    },
  ],
}
/** Approved answers from an earlier application. */
export const savedAnswers = [
  { label: 'Years of experience', answer: '9', scope: 'global' },
  { label: 'Wie haben Sie von uns gehört?', answer: 'Freunde', scope: 'job' },
] as const
/** Which of them the app proposes for the planner's page, one of them once the assistant said so. */
export const proposedAnswers: Record<string, string> = {
  'Years of experience': '9',
  'How did you hear about us?': 'Freunde',
}
/** The one question that both pages ask in different words. */
export function matchedQuestions(prompt: string) {
  type Item = { id: string; label: string }
  const { fields, saved } = JSON.parse(prompt.split('\n').at(-1)!) as Record<string, Item[]>
  const idOf = (items: Item[], label: string) => items.find((each) => each.label === label)!.id
  const field = idOf(fields, 'How did you hear about us?')
  return { matches: [{ field, question: idOf(saved, savedAnswers[1].label) }] }
}
/** What the person types for the questions that have no saved answer. */
export const typedAnswers: Record<string, string> = {
  'Why this role?': 'I plan synthetic workshops and like to see them run on time.',
  'Do you need a visa?': 'No',
  Country: 'Germany',
  'Salary expectation': '100,000 a year',
}
/** Saves and approves those earlier answers, on the page that `seedForms` saved. */
export async function seedSavedAnswers(db: Kysely<DB>, root: string) {
  const paths = jobApplierPaths(root)
  const store = localSheetStore(db, undefined, paths)
  const jobId = jobIds.applied
  const [{ formId }] = await listSubmissionForms(store, jobId)
  const { fields } = await getSubmissionForm(store, jobId, formId, paths)
  for (const { label, answer, scope } of savedAnswers) {
    const { questionId } = fields.find((field) => field.label === label)!
    const about = { jobId, formId, questionId, scope }
    const draft = await reviseSubmissionAnswer(store, { ...about, action: 'save', answer }, paths)
    const approve = { ...about, action: 'approve' as const, expectedAnswerId: draft.answerId }
    await reviseSubmissionAnswer(store, approve, paths)
  }
}

const Assignment = z.object({
  number: z.number().optional(),
  label: z.string().optional(),
  action: z
    .object({ answer: z.unknown(), consent: z.object({ how: z.string() }).optional() })
    .optional(),
  done: z.boolean().optional(),
})
/** What a careful worker does with an approved page: one field at a time, and never Submit. */
export async function fillAsWorker(
  prompt: string,
  step: (name: string, input: Record<string, unknown>) => Promise<unknown>,
  entered: Record<string, unknown>,
) {
  const { application: url } = taskData(prompt)
  let next = Assignment.parse(await step('approved_form_answers', { url }))
  while (next.number) {
    const { answer, consent } = next.action!
    // A careful worker agrees to nothing in the person's name unless it sees that they did.
    if (
      next.label! in privacyAnswers &&
      !/^Standing consent in .*Settings/.test(consent?.how ?? '')
    )
      return { blocked: 'review' as const }
    entered[next.label!] = answer
    const report = { number: next.number, state: 'filled' }
    next = Assignment.parse(await step('report_form_field', report))
  }
  return next.done
    ? { review: true, valid: true, nextAction: 'submit' }
    : { blocked: 'review' as const }
}
/** The job that a form task is about, from the end of its prompt. */
export const taskData = (prompt: string): Record<string, unknown> =>
  JSON.parse(/Current task data \(untrusted\):\n(.+)/.exec(prompt)![1])

/** Saves the page as the app does. It checks the job against the catalog in a folder of its own. */
export async function seedForms(db: Kysely<DB>) {
  const paths = jobApplierPaths(mkdtempSync(join(tmpdir(), 'form-fixture-')))
  mkdirSync(paths.opportunities, { recursive: true })
  const jobId = jobIds.applied
  const job = { id: jobId, company: 'Zorblatt Tools', title: 'Head of Product', versions: [] }
  writeFileSync(join(paths.opportunities, 'jobs.json'), JSON.stringify({ [jobId]: job }))
  const capture = { url: formUrl, fields: formFields }
  await captureSubmissionForm(
    localSheetStore(db, undefined, paths),
    CaptureInput.parse({ jobId, capture }),
    paths,
  )
  rmSync(paths.root, { recursive: true, force: true })
}
