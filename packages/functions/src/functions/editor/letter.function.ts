import { ConflictError } from '#pikku/error'
import { editApplication } from '../../job-applier/submission.js'
import { savedLetterPdf } from '../../job-applier/letter-pdf.js'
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
import { readRequirementsSoon } from '../../requirements/taken-up.js'
import { nextRun } from '../../lib/start-once.js'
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
  description: 'Open or revise a versioned cover letter.',
  auth: false,
  input: LetterCommand,
  output: LetterDraft,
  func: async (
    { catalogSheets, kysely, logger, workflowService, schedulerService },
    { id, action, ...data },
    { rpc },
  ) => {
    if (!(await permitsLetter(catalogSheets, id)))
      throw new ConflictError('Capture the employer’s cover letter field first.')
    const saved = await editApplication(kysely, id, () => letters(action, id, data))
    if (action === 'save') {
      for (const pdf of await savedLetterPdf({ kysely, catalogSheets, logger }, id)) {
        try {
          const next = await nextRun({ kysely, workflowService }, pdf)
          if (next.start)
            await rpc
              .startWorkflow('refreshLetterPdf', pdf.input, next.start)
              .catch(async (error) => {
                if (!(await workflowService?.getRun(next.runId))) throw error
              })
        } catch (error) {
          logger.warn('Cover letter PDF did not start.', error)
        }
      }
      await catalogSheets.requestSync()
      await readRequirementsSoon({ schedulerService, logger }, id)
    }
    return saved
  },
})
export const printCoverLetter = pikkuSessionlessFunc({
  description: 'Preview in memory or export the selected one-page cover letter.',
  auth: false,
  input: PrintLetterInput,
  output: PrintLetterOutput,
  func: async ({ kysely }, { id, action, version }) => ({
    base64: (await editApplication(kysely, id, () => letters(action, id, { version }))).toString(
      'base64',
    ),
  }),
})
