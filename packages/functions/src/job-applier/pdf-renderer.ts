import { json } from 'node:stream/consumers'
import { printResume, renderLetterPdf, type PrintableLetter } from './pdf.js'

export type RenderRequest = { html: string } | { draft: PrintableLetter }

// Keep personal data off the command line and reserve stdout for the binary result.
const request = (await json(process.stdin)) as RenderRequest
process.stdout.write(
  'html' in request ? await printResume(request.html) : await renderLetterPdf(request.draft),
)
