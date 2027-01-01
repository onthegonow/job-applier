// Keep this module free of imports: preview mode compares against macPdfScript.

/** The boxes of an element's words, without the spaces between them. */
const wordBoxes = `(el) => {
    const found = []
    const range = document.createRange()
    const texts = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
    for (let text; (text = texts.nextNode());)
      for (const { 0: word, index } of text.data.matchAll(/\\S+/g)) {
        range.setStart(text, index)
        range.setEnd(text, index + word.length)
        // WebKit on macOS 15 also gives an empty box at the end of the line before the word.
        found.push(...[...range.getClientRects()].filter((box) => box.width > 0))
      }
    return found
  }`

/**
 * Evaluated in the page, by Chromium in development and WebKit in the Mac app. The first words that
 * are cut off or hidden, or null. The words are measured without the spaces between them, because the
 * space at the end of a full line hangs over the edge and shows nothing.
 */
export const resumeMisfit = `(() => {
  const sheet = document.querySelector('.page')
  const header = document.querySelector('header')
  if (!sheet?.lastElementChild || !header) throw new Error('Invalid résumé layout.')
  const box = sheet.getBoundingClientRect()
  const top = header.getBoundingClientRect()
  const flows = sheet.matches('[data-flow]')
  const fields = [...sheet.querySelectorAll('[data-field]')]
  // The blocks around a long line grow with it and move their other text, so name the widest text
  // of the innermost block.
  const wide = [...sheet.querySelectorAll('li,.heading,.details,.links,article,header,section,p')]
    .filter((el) => el.scrollWidth > el.clientWidth + 1)
    .find((el, i, all) => !el.contains(all[i + 1] ?? null))
  const lines = ${wordBoxes}
  const width = (el) => el.getBoundingClientRect().width
  const line = wide && fields.filter((el) => wide.contains(el)).sort((a, b) => width(b) - width(a))[0]
  const found = line ?? wide ?? fields.find((el) => {
    if (!el.textContent.trim()) return false
    const shown = lines(el)
    const end = header.contains(el) ? top.bottom : flows ? Infinity : box.bottom
    return !shown.length || shown.some((line) =>
      line.left < box.left - 1 || line.right > box.right + 1 || line.top < box.top - 1 || line.bottom > end + 1)
  }) ?? (header.scrollHeight > header.clientHeight + 1 ? header : null)
  if (!found) return null
  const text = found.textContent.replace(/\\s+/g, ' ').trim()
  return text.length > 60 ? text.slice(0, 60).trimEnd() + '…' : text || 'résumé'
})()`

/** The @page size and margins in CSS pixels. WebKit parses them but does not apply them here. */
export const pageBox = `(() => {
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

/**
 * Where each page begins and ends. The space between two pages is on neither. Only a résumé that may
 * flow runs over pages. A page starts at a whole paragraph or bullet, with the headings above it.
 */
const pageStarts = `((height) => {
  const pages = [{ start: 0 }]
  if (!document.querySelector('.page[data-flow]')) return [{ start: 0, end: document.documentElement.scrollHeight }]
  const blocks = [...document.querySelectorAll('header,h2,.heading,p,li')].map((el) => {
    const { top, bottom } = el.getBoundingClientRect()
    return { top: Math.floor(top), bottom: Math.ceil(bottom), leads: el.matches('h2,.heading') }
  })
  blocks.forEach(({ bottom }, i) => {
    const { start } = pages.at(-1)
    if (bottom - start <= height) return
    while (i > 0 && blocks[i - 1].leads) i--
    if (blocks[i].top <= start) return
    pages.at(-1).end = i > 0 ? blocks[i - 1].bottom : blocks[i].top
    pages.push({ start: blocks[i].top })
  })
  pages.at(-1).end = blocks.at(-1).bottom
  return pages
})`

/**
 * How far the text is from the limit of `resumeMisfit` and of the page count, in printed lines:
 * below zero is over it. `height` is that of a page's text, and only a page that flows may have more
 * than one. Each line of the résumé says how many printed lines it takes and how much is on its last.
 */
export const resumeFit = `((height, most) => {
  const misfit = ${resumeMisfit}
  const sheet = document.querySelector('.page')
  const header = document.querySelector('header')
  const words = ${wordBoxes}
  const fields = [...sheet.querySelectorAll('[data-field]')].filter((el) => el.textContent.trim())
  const body = fields.filter((el) => !header.contains(el))
  let room
  if (sheet.matches('[data-flow]')) {
    const pages = ${pageStarts}(height)
    const { start, end } = pages.at(-1)
    room = (most - pages.length + 1) * height - (end - start)
  } else {
    const { bottom } = sheet.getBoundingClientRect()
    const lowest = Math.max(...body.flatMap((el) => words(el).map((box) => box.bottom)))
    // A sheet without a height of its own grows with its text, until the page is full.
    const probe = sheet.appendChild(document.createElement('div'))
    probe.style.cssText = 'flex:none;height:9999px'
    const grows = sheet.getBoundingClientRect().bottom > bottom + 1
    room = grows ? height + 9999 - document.documentElement.scrollHeight : bottom - lowest
    probe.remove()
  }
  const sample = sheet.querySelector('li') ?? body[0] ?? sheet
  const style = getComputedStyle(sample)
  const line = parseFloat(style.lineHeight) || parseFloat(style.fontSize) * 1.2
  const linesLeft = room < -1 ? -Math.ceil(-room / line) : Math.floor(Math.max(0, room) / line)
  return {
    linesLeft,
    ...(misfit && linesLeft >= 0 && { cutOff: misfit }),
    fields: fields.map((el) => {
      const boxes = words(el)
      const last = Math.max(...boxes.map((box) => box.bottom))
      const tops = boxes.map((box) => box.top).sort((a, b) => a - b)
      const text = el.textContent.match(/\\S+/g)
      const end = boxes.filter((box) => box.bottom > last - line / 2).length
      return {
        field: el.dataset.field,
        lines: tops.filter((top, i) => !i || top - tops[i - 1] > line / 2).length,
        lastLine: text.slice(-end).join(' ').length,
      }
    }),
  }
})`

// JavaScript for Automation. It never uses a print operation, so nothing can
// reach a printer. Input and output are pipes: no personal data is on the command
// line or in a temporary file.
export const macPdfScript = `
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
function resume(html, most) {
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
  if (most)
    return $(JSON.stringify(evaluate(view, ${JSON.stringify(resumeFit)} + '(' + height + ',' + most + ')')))
      .dataUsingEncoding($.NSUTF8StringEncoding)
  const misfit = evaluate(view, ${JSON.stringify(resumeMisfit)})
  if (misfit) throw new Error('overflow: ' + misfit)
  const pages = evaluate(view, ${JSON.stringify(pageStarts)} + '(' + height + ')')
  const heights = pages.map(({ start, end }) => end - start)
  if (heights.some((each) => each > height + 1)) throw new Error('pages')
  const sources = pages.map(({ start }, i) => {
    let drawn
    const options = $.WKPDFConfiguration.alloc.init
    options.rect = $.CGRectMake(0, start, width, i < pages.length - 1 ? heights[i] : height)
    view.createPDFWithConfigurationCompletionHandler(options, (data, error) => { drawn = { data } })
    const { data } = until(() => drawn)
    return $.PDFDocument.alloc.initWithData(data)
  })

  // WebKit draws one CSS pixel as one point. Scale it to the paper's real size.
  const bytes = $.NSMutableData.data
  const mediaBox = $.NSMutableData.data
  new Uint8Array(new Float64Array([0, 0, paperWidth * POINTS, paperHeight * POINTS]).buffer).forEach((byte) =>
    mediaBox.appendData($.NSData.alloc.initWithBase64EncodedStringOptions($(base64(byte)), 0)))
  const context = $.CGPDFContextCreate($.CGDataConsumerCreateWithCFData(bytes), null,
    $({ Title: evaluate(view, 'document.title') }))
  const lifts = sources.map((source) => {
    const page = source.pageAtIndex(0)
    const lift = paperHeight - top - page.boundsForBox(0).size.height
    $.CGPDFContextBeginPage(context, $({ MediaBox: mediaBox }))
    $.CGContextScaleCTM(context, POINTS, POINTS)
    $.CGContextTranslateCTM(context, left, lift)
    $.CGContextDrawPDFPage(context, page.pageRef)
    $.CGPDFContextEndPage(context)
    return lift
  })
  $.CGPDFContextClose(context)

  const document = $.PDFDocument.alloc.initWithData(bytes)
  sources.forEach((source, i) => {
    for (const link of ObjC.unwrap(source.pageAtIndex(0).annotations)) {
      if (link.URL.isNil()) continue
      const { origin, size } = link.bounds
      const copy = $.PDFAnnotation.alloc.initWithBoundsForTypeWithProperties(
        $.NSMakeRect((origin.x + left) * POINTS, (origin.y + lifts[i]) * POINTS, size.width * POINTS, size.height * POINTS),
        $('Link'), $())
      copy.URL = link.URL
      document.pageAtIndex(i).addAnnotation(copy)
    }
  })
  return document.dataRepresentation
}
function base64(byte) {
  const digits = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
  return digits[byte >> 2] + digits[(byte & 3) << 4] + '=='
}
function read(pdf) {
  const document = $.PDFDocument.alloc.initWithData($.NSData.alloc.initWithBase64EncodedStringOptions($(pdf), 0))
  const pages = document.isNil() || document.isLocked ? [] : Array.from({ length: Number(document.pageCount) }, (_, i) => document.pageAtIndex(i))
  return $(JSON.stringify({
    text: pages.map((page) => ObjC.unwrap(page.string) ?? '').join('\\n'),
    links: pages.flatMap((page) => ObjC.unwrap(page.annotations).flatMap(({ URL }) => URL.isNil() ? [] : [ObjC.unwrap(URL.absoluteString)])),
  })).dataUsingEncoding($.NSUTF8StringEncoding)
}
function run() {
  const input = $.NSFileHandle.fileHandleWithStandardInput.readDataToEndOfFile
  const request = JSON.parse(ObjC.unwrap($.NSString.alloc.initWithDataEncoding(input, $.NSUTF8StringEncoding)))
  const output = request.read ? read(request.read) : resume(request.html, request.measure)
  $.NSFileHandle.fileHandleWithStandardOutput.writeData(output)
  $.exit(0)
}`
