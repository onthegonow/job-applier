import { pikkuSessionlessFunc, pikkuVoidFunc } from '#pikku/function'
import { LetterPdfTicket, LetterPdfResult } from '../../job-applier/letter.schemas.js'
import { completedLetters, missingLetterPdfs } from '../../job-applier/letter-pdf.js'
import { nextRun } from '../../lib/start-once.js'
import { exportPdf, letterPdf } from '../../job-applier/resume-tree.js'
import { finishedLetterPdf, syncLetterPdf } from '../../job-applier/letters.js'
import { permitsLetter } from '../../job-applier/tracker.js'

export const renderCompletedLetter = pikkuSessionlessFunc({
  description: 'Render the saved letter only while its revision and completion still match.',
  auth: false,
  input: LetterPdfTicket,
  output: LetterPdfResult,
  func: async ({ kysely, catalogSheets, logger }, { id, version }) => {
    const enabled = async () =>
      (await completedLetters(kysely, id)).length > 0 && (await permitsLetter(catalogSheets, id))
    const state = await syncLetterPdf(id, version, enabled)
    const made = state === 'ready' ? finishedLetterPdf(id) : null
    if (made)
      // The person's folder can be closed to the app. The app's own PDF is there either way.
      await exportPdf(kysely, id, made.region, made.pdf, letterPdf).catch((error: unknown) =>
        logger.warn('The cover letter PDF was not put in the person’s folder.', error),
      )
    return { state }
  },
})

// Runs once at launch. Pikku resumes runs that started; this starts the ones that never did.
export const recoverLetterPdfs = pikkuVoidFunc({
  description: 'Start missing PDFs of completed cover letters when the app launches.',
  func: async (
    { kysely, catalogSheets, logger, workflowService, workflowRunService },
    _data,
    { rpc },
  ) => {
    const missing = { kysely, catalogSheets, logger, workflowRunService }
    for (const pdf of await missingLetterPdfs(missing)) {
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
