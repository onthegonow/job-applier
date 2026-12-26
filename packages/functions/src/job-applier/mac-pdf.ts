import { load } from 'cheerio'
import { ServiceUnavailableError, UnprocessableContentError } from '#pikku/error'
import { runMacScript } from './storage.js'

// PDF work for the packaged Mac app, done by macOS itself: WebKit lays out the
// résumé and PDFKit draws the preview. osascript ships with macOS and reaches both
// without a window, so the app carries no browser and no extra program to sign.

/** Evaluated in the page, by Chromium in development and WebKit in the Mac app. */
export const resumeOverflows = `(() => {
  const sheet = document.querySelector('.page')
  const header = document.querySelector('header')
  if (!sheet?.lastElementChild || !header) throw new Error('Invalid résumé layout.')
  return [...sheet.querySelectorAll('li,.heading,.details,.links,article,header,section,p')].some(
    (el) => el.scrollWidth > el.clientWidth + 1,
  ) || header.scrollHeight > header.clientHeight + 1
})()`

/** The @page size and margins in CSS pixels. WebKit parses them but does not apply them here. */
const pageBox = `(() => {
  const rules = [...document.styleSheets].flatMap((sheet) => [...sheet.cssRules])
  const style = rules.filter((rule) => rule instanceof CSSPageRule).at(-1)?.style
  const px = (length) => {
    if (!length) return 0
    const probe = document.body.appendChild(document.createElement('div'))
    probe.style.cssText = 'position:absolute;box-sizing:content-box;padding:0;border:0;width:' + length
    const width = parseFloat(getComputedStyle(probe).width)
    probe.remove()
    return width || 0
  }
  const names = { a4: ['210mm', '297mm'], letter: ['8.5in', '11in'], legal: ['8.5in', '14in'] }
  const words = (style?.getPropertyValue('size') || 'letter').toLowerCase().split(/\\s+/)
  const lengths = words.filter((word) => /^[\\d.]/.test(word))
  const named = words.map((word) => names[word]).find(Boolean) ?? names.letter
  const size = (lengths.length ? [lengths[0], lengths[1] ?? lengths[0]] : named).map(px)
  if (words.includes('landscape')) size.sort((a, b) => b - a)
  return {
    size,
    margin: ['top', 'right', 'bottom', 'left'].map((side) => px(style?.getPropertyValue('margin-' + side))),
  }
})()`

// JavaScript for Automation. It never uses a print operation, so nothing can
// reach a printer. Input and output are pipes: no personal data is on the command
// line or in a temporary file.
const script = `
ObjC.import('AppKit'); ObjC.import('WebKit'); ObjC.import('Quartz'); ObjC.import('stdlib')
const POINTS = 0.75
function until(ready) {
  const end = Date.now() + 15000
  for (;;) {
    const value = ready()
    if (value) return value
    if (Date.now() > end) throw new Error('timeout')
    $.NSRunLoop.currentRunLoop.runModeBeforeDate(
      $.NSDefaultRunLoopMode, $.NSDate.dateWithTimeIntervalSinceNow(0.02))
  }
}
function evaluate(view, source) {
  let answer
  view.evaluateJavaScriptCompletionHandler('JSON.stringify({ value: ' + source + ' })', (value, error) => {
    answer = { json: ObjC.unwrap(value) }
  })
  const { json } = until(() => answer)
  if (!json) throw new Error('layout')
  return JSON.parse(json).value
}
function resume(html) {
  $.NSApplication.sharedApplication.setActivationPolicy($.NSApplicationActivationPolicyProhibited)
  const config = $.WKWebViewConfiguration.alloc.init
  config.websiteDataStore = $.WKWebsiteDataStore.nonPersistentDataStore
  config.defaultWebpagePreferences.allowsContentJavaScript = false
  const view = $.WKWebView.alloc.initWithFrameConfiguration($.NSMakeRect(0, 0, 816, 1056), config)
  view.mediaType = $('print')
  view.loadHTMLStringBaseURL($(html), $())
  until(() => !view.loading)
  until(() => evaluate(view, "document.fonts.status === 'loaded'"))

  const { size: [paperWidth, paperHeight], margin: [top, right, bottom, left] } = evaluate(view, ${JSON.stringify(pageBox)})
  const width = Math.round(paperWidth - left - right)
  const height = Math.round(paperHeight - top - bottom)
  view.setFrameSize($.NSMakeSize(width, height))
  until(() => evaluate(view, 'innerWidth === ' + width + ' && innerHeight === ' + height))
  if (evaluate(view, ${JSON.stringify(resumeOverflows)})) throw new Error('overflow')
  if (evaluate(view, 'document.documentElement.scrollHeight') > height + 1) throw new Error('pages')

  let drawn
  const options = $.WKPDFConfiguration.alloc.init
  options.rect = $.CGRectMake(0, 0, width, height)
  view.createPDFWithConfigurationCompletionHandler(options, (data, error) => { drawn = { data } })
  const { data } = until(() => drawn)
  const source = $.PDFDocument.alloc.initWithData(data).pageAtIndex(0)

  // WebKit draws one CSS pixel as one point. Scale it to the paper's real size.
  const bytes = $.NSMutableData.data
  const mediaBox = $.NSMutableData.data
  new Uint8Array(new Float64Array([0, 0, paperWidth * POINTS, paperHeight * POINTS]).buffer).forEach((byte) =>
    mediaBox.appendData($.NSData.alloc.initWithBase64EncodedStringOptions($(base64(byte)), 0)))
  const context = $.CGPDFContextCreate($.CGDataConsumerCreateWithCFData(bytes), null,
    $({ Title: evaluate(view, 'document.title') }))
  $.CGPDFContextBeginPage(context, $({ MediaBox: mediaBox }))
  $.CGContextScaleCTM(context, POINTS, POINTS)
  const lift = paperHeight - top - source.boundsForBox(0).size.height
  $.CGContextTranslateCTM(context, left, lift)
  $.CGContextDrawPDFPage(context, source.pageRef)
  $.CGPDFContextEndPage(context)
  $.CGPDFContextClose(context)

  const document = $.PDFDocument.alloc.initWithData(bytes)
  for (const link of ObjC.unwrap(source.annotations)) {
    if (link.URL.isNil()) continue
    const { origin, size } = link.bounds
    const copy = $.PDFAnnotation.alloc.initWithBoundsForTypeWithProperties(
      $.NSMakeRect((origin.x + left) * POINTS, (origin.y + lift) * POINTS, size.width * POINTS, size.height * POINTS),
      $('Link'), $())
    copy.URL = link.URL
    document.pageAtIndex(0).addAnnotation(copy)
  }
  return document.dataRepresentation
}
function base64(byte) {
  const digits = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
  return digits[byte >> 2] + digits[(byte & 3) << 4] + '=='
}
function preview(pdf) {
  const document = $.PDFDocument.alloc.initWithData($.NSData.alloc.initWithBase64EncodedStringOptions($(pdf), 0))
  if (document.isNil() || Number(document.pageCount) !== 1) throw new Error('preview')
  const page = document.pageAtIndex(0)
  const { width, height } = page.boundsForBox(0).size
  const bitmap = $.NSBitmapImageRep.alloc.initWithBitmapDataPlanesPixelsWidePixelsHighBitsPerSampleSamplesPerPixelHasAlphaIsPlanarColorSpaceNameBytesPerRowBitsPerPixel(
    null, Math.ceil(width * 2), Math.ceil(height * 2), 8, 4, true, false, $.NSDeviceRGBColorSpace, 0, 0)
  const context = $.NSGraphicsContext.graphicsContextWithBitmapImageRep(bitmap).CGContext
  $.CGContextSetRGBFillColor(context, 1, 1, 1, 1)
  $.CGContextFillRect(context, $.CGRectMake(0, 0, width * 2, height * 2))
  $.CGContextScaleCTM(context, 2, 2)
  page.drawWithBoxToContext(0, context)
  return bitmap.representationUsingTypeProperties($.NSBitmapImageFileTypePNG, $({}))
}
function run() {
  const input = $.NSFileHandle.fileHandleWithStandardInput.readDataToEndOfFile
  const request = JSON.parse(ObjC.unwrap($.NSString.alloc.initWithDataEncoding(input, $.NSUTF8StringEncoding)))
  const output = request.pdf ? preview(request.pdf) : resume(request.html)
  $.NSFileHandle.fileHandleWithStandardOutput.writeData(output)
  $.exit(0)
}`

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
  const { output, log } = await runMacScript(script, JSON.stringify(request), program)
  if (output.subarray(0, 4).toString('latin1') === signature) return output
  const reason = reasons[/Error: (\w+) \(-?\d+\)\s*$/.exec(log)?.[1] ?? '']
  if (reason) throw new UnprocessableContentError(reason)
  throw Object.assign(
    new ServiceUnavailableError(
      'macOS could not create the PDF. Job Applier uses the WebKit and PDF tools built into macOS, and they did not respond on this Mac.',
    ),
    { cause: log.slice(0, 2000) },
  )
}

/** Archived HTML never runs scripts or reaches the network, as in the Chromium renderer. */
function sealed(html: string) {
  const $ = load(html)
  $('link, base, meta[http-equiv]').remove()
  $('head').prepend(
    `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:">`,
  )
  return $.html()
}

export const printMacResume = (html: string, program?: string) =>
  macPdf({ html: sealed(html) }, '%PDF', program)

export const previewMacPdf = (pdf: Buffer, program?: string) =>
  macPdf({ pdf: pdf.toString('base64') }, '\x89PNG', program)
