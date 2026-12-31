import { ConflictError } from '#pikku/error'
import { editApplication } from '../../job-applier/submission.js'
import { keepReviewedLetter } from '../../job-applier/document-proposals.js'
import { generatedLetter, keepGeneratedLetter } from '../../job-applier/generated-letter.js'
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
import { recordExport } from '../../learning/approvals.js'
import { unlessItFails } from '../../learning/learning-store.js'
import { recordLetterEdit, side } from '../../learning/letter-lines.js'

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
    { catalogSheets, kysely, logger, workflowService, workflowRunService, schedulerService },
    { id, action, ...data },
    { rpc },
  ) => {
    if (!(await permitsLetter(catalogSheets, id)))
      throw new ConflictError('Capture the employer’s cover letter field first.')
    const saved = await editApplication(kysely, id, async () => {
      const { current: before } = readDraft(id, jobApplierPaths())
      const generated = await generatedLetter(kysely, id)
      const draft = await letters(action, id, data, undefined, generated)
      const open = !!draft.generated?.open
      if (generated && generated.open !== open)
        await keepGeneratedLetter(kysely, id, { ...generated, open })
      if (action === 'save')
        await unlessItFails(logger, () => recordLetterEdit(kysely, before?.text ?? '', draft.text))
      if (generated?.open && !open)
        await keepReviewedLetter({ kysely, workflowService, workflowRunService }, id)
      return draft
    })
    if (action === 'save') {
      await rpc.invoke('keepLinesSoon', { jobId: id })
      await rpc.invoke('refreshLetterPdfSoon', { id })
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
  func: async ({ kysely }, { id, action, version }, { rpc }) => {
    const pdf = await editApplication(kysely, id, async () => {
      const made = await letters(action, id, { version })
      const { current, version: exported } = readDraft(id, jobApplierPaths())
      // Exporting it approves every sentence in it.
      if (action === 'export' && current)
        await recordExport(
          kysely,
          { jobId: id, document: 'letter', region: side(current.region) },
          exported,
        )
      return made
    })
    if (action === 'export') await rpc.invoke('keepLinesSoon', { jobId: id })
    return { base64: pdf.toString('base64') }
  },
})

export const refreshLetterPdfSoon = pikkuSessionlessFunc({
  description: 'Make the PDF of a saved letter again, when its step is checked.',
  auth: false,
  input: JobKey,
  func: async ({ kysely, catalogSheets, workflowService, logger }, { id }, { rpc }) => {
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
  },
})
