import { json } from 'node:stream/consumers'
import { measureResume, printResume, renderLetterPdf, type PrintableLetter } from './pdf.js'

/** `measure` is the number of pages it may have: then the answer is its fit, and no PDF. */
export type RenderRequest = { html: string; measure?: number } | { draft: PrintableLetter }

// Keep personal data off the command line and reserve stdout for the binary result.
const request = (await json(process.stdin)) as RenderRequest
process.stdout.write(
  !('html' in request)
    ? await renderLetterPdf(request.draft)
    : request.measure
      ? await measureResume(request.html, request.measure)
      : await printResume(request.html),
)
