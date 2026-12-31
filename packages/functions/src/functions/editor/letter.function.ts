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
import { listLetters, readArchive, readDraft, letters } from '../../job-applier/letters.js'
import { jobApplierPaths } from '../../job-applier/storage.js'
import { saveApprovedLines } from '../../learning/approved-lines.js'
import { unlessItFails } from '../../learning/learning-store.js'
import { recordLetterEdit } from '../../learning/letter-lines.js'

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
    const saved = await editApplication(kysely, id, async () => {
      const before = readDraft(id, jobApplierPaths()).current?.text ?? ''
      const draft = await letters(action, id, data)
      if (action === 'save')
        await unlessItFails(logger, () => recordLetterEdit(kysely, before, draft.text))
      return draft
    })
    if (action === 'save') {
      await rpc.invoke('keepLinesSoon', { jobId: id })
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
  func: async ({ kysely, catalogSheets, logger }, { id, action, version }) => {
    const pdf = await editApplication(kysely, id, () => letters(action, id, { version }))
    // Exporting it approves every sentence in it.
    if (action === 'export')
      await unlessItFails(logger, () => saveApprovedLines({ kysely, catalogSheets }, id, 'letter'))
    return { base64: pdf.toString('base64') }
  },
})
