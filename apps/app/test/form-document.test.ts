import { expect, test } from 'bun:test'
import { documentStep } from '../src/lib/form-document'

const file = { kind: 'file', acceptsLetter: false }

test('only résumé attachments link to the résumé step', () => {
  for (const prompt of ['Resume', 'Upload résumé / CV', 'CV', 'Lebenslauf', 'Curriculum vitae'])
    expect(documentStep(file, prompt, false)).toBe('resume')
  for (const prompt of ['Autofill from resume', 'Auto-fill with CV', 'Portfolio', 'Other files'])
    expect(documentStep(file, prompt, true)).toBeUndefined()
  expect(documentStep({ ...file, kind: 'text' }, 'Resume URL', true)).toBeUndefined()
})

test('letter fields follow the job’s detected cover letter support', () => {
  for (const kind of ['file', 'textarea']) {
    const field = { kind, acceptsLetter: true }
    expect(documentStep(field, 'Cover Letter', true)).toBe('letter')
    expect(documentStep(field, 'Cover Letter', false)).toBeUndefined()
  }
})
