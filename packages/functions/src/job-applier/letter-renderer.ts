import { json } from 'node:stream/consumers'
import { renderLetterPdf, previewLetterPdf, type PrintableLetter } from './pdf.js'

// Receive the draft via stdin so it never appears in command arguments.
const { draft, preview } = (await json(process.stdin)) as {
  draft: PrintableLetter
  preview: boolean
}
const pdf = await renderLetterPdf(draft)
process.stdout.write(preview ? await previewLetterPdf(pdf) : pdf)
