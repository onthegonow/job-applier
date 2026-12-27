// Forms and answers: one page with 17 questions, as application sites show them. Some labels are
// missing or very long, and some options are empty.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Kysely } from 'kysely'
import type { DB } from '#job-db/schema.gen.js'
import { CaptureInput } from '../../../../src/functions/forms/forms.schemas.js'
import { captureSubmissionForm } from '../../../../src/job-applier/forms.js'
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
