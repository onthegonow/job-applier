import { permitsLetter } from '../../job-applier/tracker.js'
import {
  JobKey,
  ListLetterInput,
  LetterCatalog,
  ArchiveDocument,
  LetterCommand,
  LetterDraft,
  PrintLetterInput,
  PrintLetterOutput,
} from '../../job-applier/letter.schemas.js'
import { pikkuSessionlessFunc } from '#pikku/function'
import { listLetters, readArchive, letters } from '../../job-applier/letters.js'

export const listOpportunities = pikkuSessionlessFunc({
  description: 'List local job archives and available draft regions.',
  auth: false,
  readonly: true,
  input: ListLetterInput,
  output: LetterCatalog,
  func: async () => ({ jobs: await listLetters() }),
})
export const getJobArchive = pikkuSessionlessFunc({
  description: 'Read the inert saved HTML of one opportunity.',
  auth: false,
  readonly: true,
  input: JobKey,
  output: ArchiveDocument,
  func: async (_, { id }) => ({ html: await readArchive(id) }),
})
export const editCoverLetter = pikkuSessionlessFunc({
  description: 'Open, revise or explicitly regenerate a versioned cover letter.',
  auth: false,
  input: LetterCommand,
  output: LetterDraft,
  func: async ({ catalogSheets }, { id, action, ...data }) => {
    if (!(await permitsLetter(catalogSheets, id)))
      throw new Error('Capture the employer’s cover letter field first.')
    const saved = await letters(action, id, data)
    if (action === 'save' || action === 'generate') await catalogSheets.requestSync()
    return saved
  },
})
export const printCoverLetter = pikkuSessionlessFunc({
  description: 'Preview in memory or export the selected one-page cover letter.',
  auth: false,
  input: PrintLetterInput,
  output: PrintLetterOutput,
  func: async (_, { id, action, version }) => ({
    base64: (await letters(action, id, { version })).toString('base64'),
  }),
})
