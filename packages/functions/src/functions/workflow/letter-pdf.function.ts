import { pikkuSessionlessFunc, pikkuVoidFunc } from '#pikku/function'
import { LetterPdfTicket, LetterPdfResult } from '../../job-applier/letter.schemas.js'
import { completedLetters, pendingLetterPdfs } from '../../job-applier/letter-pdf.js'
import { syncLetterPdf } from '../../job-applier/letters.js'
import { permitsLetter } from '../../job-applier/tracker.js'

export const renderCompletedLetter = pikkuSessionlessFunc({
  description: 'Render the saved letter only while its revision and completion still match.',
  auth: false,
  input: LetterPdfTicket,
  output: LetterPdfResult,
  func: async ({ kysely, catalogSheets }, { id, version }) => {
    const enabled = async () =>
      (await completedLetters(kysely, id)).length > 0 && (await permitsLetter(catalogSheets, id))
    return { state: await syncLetterPdf(id, version, enabled) }
  },
})

export const recoverLetterPdfs = pikkuVoidFunc({
  description: 'Recover missing or outdated local PDFs for completed cover letters.',
  func: async ({ kysely, catalogSheets, logger }, _data, { rpc }) => {
    for (const pdf of await pendingLetterPdfs({ kysely, catalogSheets, logger })) {
      await rpc
        .startWorkflow('refreshLetterPdf', pdf)
        .catch(() => logger.warn('Cover letter PDF queued for recovery.'))
    }
  },
})
