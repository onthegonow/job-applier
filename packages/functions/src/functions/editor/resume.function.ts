import {
  NoFields,
  ResumeView,
  ResumeData,
  GetResumeInput,
  SaveResumeInput,
  OriginalImage,
} from '../../job-applier/resume.schemas.js'
import { pikkuSessionlessFunc } from '#pikku/function'
import { comparison, originalResume, resume } from '../../job-applier/drafts.js'

export const getComparison = pikkuSessionlessFunc({
  description: 'Load the saved comparison layout.',
  auth: false,
  readonly: true,
  input: NoFields,
  output: ResumeView,
  func: async () => comparison(),
})
export const saveComparison = pikkuSessionlessFunc({
  description: 'Remember a pair of different résumé versions.',
  auth: false,
  input: ResumeView,
  output: ResumeView,
  func: async (_, data) => comparison(data),
})
export const getResume = pikkuSessionlessFunc({
  description: 'Load editable fields and the regional print template.',
  auth: false,
  readonly: true,
  input: GetResumeInput,
  output: ResumeData,
  func: async (_, { region }) => resume(region),
})
export const saveResume = pikkuSessionlessFunc({
  description: 'Compare prior field values before saving edits and preserving history.',
  auth: false,
  input: SaveResumeInput,
  output: ResumeData,
  func: async ({ catalogSheets }, { region, changes }) => {
    const saved = await resume(region, changes)
    if (!saved.conflicts.length) await catalogSheets.requestSync()
    return saved
  },
})
export const getOriginalResume = pikkuSessionlessFunc({
  description: 'Load the read-only original résumé.',
  auth: false,
  readonly: true,
  input: NoFields,
  output: OriginalImage,
  func: async () => ({ image: originalResume() }),
})
