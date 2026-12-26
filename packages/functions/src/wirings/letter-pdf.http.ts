import { wireHTTP } from '#pikku/http'
import { localOperator } from '../middleware/local-operator.middleware.js'
import { recoverLetterPdfs } from '../functions/workflow/letter-pdf.function.js'
// The launch hook calls this by name, and Pikku only registers functions that are wired.
wireHTTP({
  method: 'post',
  route: '/editor/letter-pdfs/missing',
  auth: false,
  func: recoverLetterPdfs,
  middleware: [localOperator],
})
