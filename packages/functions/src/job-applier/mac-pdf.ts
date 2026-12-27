import { load } from 'cheerio'
import { ServiceUnavailableError, UnprocessableContentError } from '#pikku/error'
import { runMacPdf } from './storage.js'

// PDF work for the packaged Mac app, done by macOS itself: WebKit lays out the
// résumé and PDFKit draws the preview. osascript ships with macOS and reaches both
// without a window, so the app carries no browser and no extra program to sign.

const reasons: Record<string, string> = {
  overflow: 'Tailored résumé overflows. Shorten the text and retry.',
  pages: 'Tailored résumé exceeds one page.',
  layout: 'Invalid résumé layout.',
  preview: 'Letter preview requires a one-page PDF.',
}

async function macPdf(
  request: { html: string } | { pdf: string },
  signature: string,
  program?: string,
): Promise<Buffer> {
  const { output, failed, log } = await runMacPdf(JSON.stringify(request), program)
  const whole = signature !== '%PDF' || output.subarray(-1024).includes('%%EOF')
  if (!failed && whole && output.subarray(0, 4).toString('latin1') === signature) return output
  const reason = reasons[/Error: (\w+) \(-?\d+\)\s*$/.exec(log)?.[1] ?? '']
  if (reason) throw new UnprocessableContentError(reason)
  throw Object.assign(
    new ServiceUnavailableError(
      'macOS could not create the PDF. Job Applier uses the WebKit and PDF tools built into macOS, and they did not respond on this Mac.',
    ),
    { cause: log.slice(0, 2000) },
  )
}

/** The text of a PDF and the addresses of its links. A scan, or a file that cannot open, has none. */
export async function macPdfText(pdf: Buffer): Promise<{ text: string; links: string[] }> {
  const { output, failed, log } = await runMacPdf(JSON.stringify({ read: pdf.toString('base64') }))
  if (!failed) return JSON.parse(output.toString('utf8'))
  throw Object.assign(new ServiceUnavailableError('macOS could not read this PDF. Try again.'), {
    cause: log.slice(0, 2000),
  })
}

/** Archived HTML never runs scripts or reaches the network, as in the Chromium renderer. */
function sealed(html: string) {
  const $ = load(html, { scriptingEnabled: false })
  $('link, base, noscript, meta[http-equiv]').remove()
  $('head').prepend(
    `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:">`,
  )
  return $.html()
}

export const printMacResume = (html: string, program?: string) =>
  macPdf({ html: sealed(html) }, '%PDF', program)

export const previewMacPdf = (pdf: Buffer, program?: string) =>
  macPdf({ pdf: pdf.toString('base64') }, '\x89PNG', program)
