import { json } from 'node:stream/consumers'
import { printResume, renderLetterPdf, previewLetterPdf, type PrintableLetter } from './pdf.js'

export type RenderRequest = { html: string } | { draft: PrintableLetter; preview: boolean }

// Keep personal data off the command line and reserve stdout for the binary result.
const request = (await json(process.stdin)) as RenderRequest
if ('html' in request) {
  process.stdout.write(await printResume(request.html))
} else {
  const pdf = await renderLetterPdf(request.draft)
  process.stdout.write(request.preview ? await previewLetterPdf(pdf) : pdf)
}
