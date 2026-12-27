import { join } from 'node:path'
import PDFDocument from 'pdfkit'
import type { Canvas } from '@napi-rs/canvas'
import { UnprocessableContentError } from '#pikku/error'
import { flows } from './drafts.js'
import { resumeMisfit } from './mac-pdf-script.js'
import { assertPrinted, overflows, previewMacPdf, printMacResume } from './mac-pdf.js'
import { chromiumArgs, chromiumOverride, pathExists, type Region } from './storage.js'

export type PrintableLetter = {
  region: Region
  title: string
  company: string
  date: string
  text: string
  contact: { name: string; email: string; website: string; phone?: string }
}

// Bun runs a compiled server from /$bunfs. It has no node_modules beside it for PDF.js, its canvas or Playwright.
const macApp = process.platform === 'darwin' && import.meta.url.includes('/$bunfs/')

const fontDirectory = '/System/Library/Fonts/Supplemental'
const font = (name: string, fallback: string): string => {
  const filename = join(fontDirectory, name + '.ttf')
  return pathExists(filename) ? filename : fallback
}

async function openPdf(pdf: Buffer) {
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs')
  return getDocument({ data: new Uint8Array(pdf), useSystemFonts: true })
}

/** As the region writes a date: December 27, 2026 or 27 December 2026. */
export const letterDate = (date: Date, region: Region) =>
  new Intl.DateTimeFormat(region === 'US' ? 'en-US' : 'en-GB', {
    day: region === 'US' ? 'numeric' : '2-digit',
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(date)

export async function renderLetterPdf(draft: PrintableLetter): Promise<Buffer> {
  const paragraphs = draft.text
    .trim()
    .split(/\n\s*\n/)
    .map((text) => text.trim())
    .filter(Boolean)
  if (!paragraphs.length)
    throw new UnprocessableContentError('Write the letter before previewing it.')

  const date = new Date(draft.date + 'T12:00:00Z')
  if (Number.isNaN(date.getTime())) throw new Error('The saved letter has an invalid date.')
  const doc = new PDFDocument({
    size: draft.region === 'EU' ? 'A4' : 'Letter',
    margin: 0,
    // The default, Helvetica, is a file that a compiled server does not contain.
    font: font('Arial', 'Helvetica'),
    info: {
      Title: `${draft.title} | ${draft.company} | ${draft.contact.name}`,
      Author: draft.contact.name,
      CreationDate: date,
      ModDate: date,
    },
  })
  const { width, height } = doc.page
  const margin = 52
  const content = width - 2 * margin
  const ink = '#242320'
  const muted = '#545652'
  const copper = '#A45124'
  const serif = font('Georgia', 'Times-Roman')
  const sans = font('Arial', 'Helvetica')
  const bold = font('Arial Bold', 'Helvetica-Bold')
  const label = `${draft.title}  ·  ${draft.company}`
  const dateLabel = letterDate(date, draft.region)
  const { email, phone, website } = draft.contact
  const contacts = [
    { text: email, link: 'mailto:' + email },
    ...(phone ? [{ text: phone, link: 'tel:' + phone.replace(/[^\d+]/g, '') }] : []),
    ...(website ? [{ text: website, link: 'https://' + website }] : []),
  ]

  doc.font(sans).fontSize(10)
  const dateWidth = doc.widthOfString(dateLabel)
  const contactWidth = Math.max(...contacts.map(({ text }) => doc.widthOfString(text))) + 4
  let nameSize = 25
  doc.font(serif).fontSize(nameSize)
  while (nameSize > 15 && doc.widthOfString(draft.contact.name) > content - contactWidth - 16) {
    doc.fontSize(--nameSize)
  }
  if (
    contactWidth >= content ||
    doc.widthOfString(draft.contact.name) > content - contactWidth - 16
  ) {
    throw new UnprocessableContentError('Shorten the contact information before previewing.')
  }
  const labelWidth = content - dateWidth - 18
  doc.font(bold).fontSize(12.5)
  const titleHeight = doc.heightOfString(label, { width: labelWidth })
  const top = 104 + titleHeight + 20
  const candidate = [11.5, 11.25, 11, 10.75, 10.5]
    .map((point) => {
      doc.font(serif).fontSize(point)
      const gap = point * 1.14
      const lineGap = point * 0.26
      const heights = paragraphs.map((text) =>
        doc.heightOfString(text, { width: content, lineGap }),
      )
      const total = heights.reduce((a, b) => a + b, 0) + gap * (paragraphs.length - 1)
      return { point, gap, lineGap, heights, total }
    })
    .find((layout) => top + layout.total <= height - 46)
  if (!candidate)
    throw new UnprocessableContentError(
      'This exceeds one page. Shorten the letter and preview again.',
    )

  const chunks: Buffer[] = []
  const result = new Promise<Buffer>((resolve, reject) => {
    doc.on('data', (chunk) => chunks.push(chunk))
    doc.once('error', reject)
    doc.once('end', () => resolve(Buffer.concat(chunks)))
    doc.once('pageAdded', () =>
      reject(
        new UnprocessableContentError(
          'This exceeds one page. Shorten the letter and preview again.',
        ),
      ),
    )
  })
  doc
    .font(serif)
    .fontSize(nameSize)
    .fillColor(ink)
    .text(draft.contact.name, margin, 48, { lineBreak: false })
  doc.font(sans).fontSize(10).fillColor(muted)
  // Three lines stand closer together, so that they end above the rule.
  const [first, step] = contacts.length > 2 ? [44, 14] : [48, 15]
  contacts.forEach(({ text, link }, index) =>
    doc.text(text, width - margin - contactWidth, first + index * step, {
      width: contactWidth,
      align: 'right',
      lineBreak: false,
      link,
    }),
  )
  doc
    .strokeColor(copper)
    .lineWidth(1.3)
    .moveTo(margin, 90)
    .lineTo(width - margin, 90)
    .stroke()
  doc
    .font(sans)
    .fontSize(10)
    .fillColor(muted)
    .text(dateLabel, width - margin - dateWidth, 106, { lineBreak: false })
  doc.font(bold).fontSize(12.5).fillColor(copper).text(label, margin, 104, { width: labelWidth })
  doc.font(serif).fontSize(candidate.point).fillColor(ink)
  let y = top
  paragraphs.forEach((text, index) => {
    doc.text(text, margin, y, { width: content, lineGap: candidate.lineGap })
    y += candidate.heights[index] + candidate.gap
  })
  doc.end()
  return result
}

export async function previewLetterPdf(pdf: Buffer): Promise<Buffer> {
  if (macApp) return previewMacPdf(pdf)
  const loading = await openPdf(pdf)
  try {
    const document = await loading.promise
    if (document.numPages !== 1) throw new Error('Letter preview requires a one-page PDF.')
    const page = await document.getPage(1)
    const viewport = page.getViewport({ scale: 2 })
    // PDF.js loads the platform-specific renderer at runtime. Use its own
    // drawing context so the backend bundler never inlines a native addon.
    const factory = document.canvasFactory as {
      create(width: number, height: number): { canvas: Canvas; context: CanvasRenderingContext2D }
    }
    const { canvas, context } = factory.create(
      Math.ceil(viewport.width),
      Math.ceil(viewport.height),
    )
    await page.render({ canvas: null, canvasContext: context, viewport }).promise
    return canvas.toBuffer('image/png') as Buffer
  } finally {
    await loading.destroy()
  }
}

export async function printResume(html: string): Promise<Buffer> {
  if (macApp) return printMacResume(html)
  const { chromium } = await import('playwright-core')
  const macChrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
  const executablePath =
    chromiumOverride() ||
    (pathExists(chromium.executablePath())
      ? chromium.executablePath()
      : pathExists(macChrome)
        ? macChrome
        : undefined)
  const browser = await chromium.launch({
    executablePath,
    args: chromiumArgs(),
    timeout: 15_000,
  })
  try {
    const page = await browser.newPage({ offline: true, javaScriptEnabled: false })
    page.setDefaultTimeout(15_000)
    await page.emulateMedia({ media: 'print' })
    await page.setContent(html, { timeout: 15_000, waitUntil: 'load' })
    const misfit = await page.evaluate<string | null>(
      `document.fonts.ready.then(() => ${resumeMisfit})`,
    )
    if (misfit) throw new UnprocessableContentError(overflows(misfit))
    const pdf = await page.pdf({ preferCSSPageSize: true, printBackground: true, tagged: true })
    const loading = await openPdf(pdf)
    try {
      const printed = await loading.promise
      if (printed.numPages !== 1 && !flows(html))
        throw new UnprocessableContentError('The résumé exceeds one page.')
      let text = ''
      for (let n = 1; n <= printed.numPages; n++) {
        const { items } = await (await printed.getPage(n)).getTextContent()
        text += items.map((item) => ('str' in item ? item.str : '')).join('')
      }
      assertPrinted(html, text)
    } finally {
      await loading.destroy()
    }
    return pdf
  } finally {
    await browser.close()
  }
}
