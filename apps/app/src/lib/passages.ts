// The rendered résumé has block separators in innerText that are absent from DOM
// ranges. Match visible characters, then take the exact original document slice.
type Point = { node: Text; offset: number; position: number }
const visible = (s: string) => s.replace(/\s/gu, '').toLowerCase()
export function locate(quote: string, start: number, text: string) {
  if (text.startsWith(quote, start)) return start
  const at = text.indexOf(quote)
  return at === text.lastIndexOf(quote) ? at : -1
}
function points(root: HTMLElement, text: string) {
  const walker = root.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  const result: Point[] = []
  let pos = 0
  while (walker.nextNode()) {
    const node = walker.currentNode as Text
    if (!node.parentElement?.getClientRects().length) continue
    for (let offset = 0; offset < node.length; offset++) {
      if (/\s/u.test(node.data[offset])) continue
      while (pos < text.length && /\s/u.test(text[pos])) pos++
      if (pos >= text.length || visible(node.data[offset]) !== visible(text[pos])) return []
      result.push({ node, offset, position: pos++ })
    }
  }
  return result
}
export function readSelection(root: HTMLElement, text: string) {
  const selection = root.ownerDocument.getSelection()
  if (!selection?.rangeCount || selection.isCollapsed) return
  const range = selection.getRangeAt(0)
  if (!root.contains(range.commonAncestorContainer)) return
  const chosen = range.toString().trim()
  if (!chosen) return
  const chars = points(root, text)
  const start = chars.find(
    (p) =>
      range.comparePoint(p.node, p.offset) === 0 && range.comparePoint(p.node, p.offset + 1) === 0,
  )
  if (start) {
    const last = chars[chars.indexOf(start) + visible(chosen).length - 1]
    if (last) {
      const quote = text.slice(start.position, last.position + 1)
      if (visible(quote) === visible(chosen)) return { quote, start: start.position }
    }
  }
  // Do not guess which occurrence was selected if the browser flattened markup.
  const at = text.indexOf(chosen)
  if (at >= 0 && at === text.lastIndexOf(chosen)) return { quote: chosen, start: at }
  return null
}

type Passage = { quote: string; start: number }
export function paint(root: HTMLElement, text: string, passages: Passage[], reveal = false) {
  const doc = root.ownerDocument
  const ranges: Range[] = []
  if (passages.length) {
    const chars = points(root, text)
    for (const p of passages) {
      const start = locate(p.quote, p.start, text)
      if (start < 0) continue
      const first = chars.find((c) => c.position === start)
      const last = chars.find((c) => c.position === start + p.quote.length - 1)
      if (!first || !last) continue
      const r = doc.createRange()
      r.setStart(first.node, first.offset)
      r.setEnd(last.node, last.offset + 1)
      ranges.push(r)
    }
  }
  return highlight(root, ranges, reveal)
}

// A posting can split one quote across bold text, links and list items.
// Keep DOM positions for every non-space character so the archive stays intact.
export function markPosting(article: HTMLElement, quote: string) {
  const doc = article.ownerDocument
  const walker = doc.createTreeWalker(article, NodeFilter.SHOW_TEXT)
  const positions: { node: Text; offset: number }[] = []
  const normalize = (value: string) =>
    visible(value).replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[–—]/g, '-')
  let plain = ''
  while (walker.nextNode()) {
    const node = walker.currentNode as Text
    if (!node.parentElement?.getClientRects().length) continue
    for (let offset = 0; offset < node.length; offset++) {
      const value = normalize(node.data[offset])
      plain += value
      for (let i = 0; i < value.length; i++) positions.push({ node, offset })
    }
  }
  const phrase = normalize(quote)
  const start = plain.indexOf(phrase)
  if (!phrase || start < 0) return
  const first = positions[start],
    last = positions[start + phrase.length - 1]
  const range = doc.createRange()
  range.setStart(first.node, first.offset)
  range.setEnd(last.node, last.offset + 1)
  return highlight(article, [range], true)
}

function highlight(root: HTMLElement, ranges: Range[], reveal: boolean) {
  const doc = root.ownerDocument
  const win = doc.defaultView
  if (!win || !ranges.length) return
  const key = 'job-evidence'
  const style = doc.createElement('style')
  const colors = getComputedStyle(document.documentElement)
  style.textContent =
    '::highlight(job-evidence){background-color:' +
    colors.getPropertyValue('--color-score-fair') +
    ';color:' +
    colors.getPropertyValue('--color-score-ink') +
    '}'
  doc.head.append(style)
  if (win.CSS.highlights && win.Highlight) {
    win.CSS.highlights.set(key, new win.Highlight(...ranges))
  } else if (reveal) {
    doc.getSelection()?.removeAllRanges()
    doc.getSelection()?.addRange(ranges[0])
  }
  if (reveal) {
    const rect = ranges[0].getBoundingClientRect()
    const scroller = root.closest<HTMLElement>('[data-letter-scroll]')
    const bounds = scroller?.getBoundingClientRect()
    const height = scroller?.clientHeight ?? win.innerHeight
    const offset = rect.top - (bounds?.top ?? 0)
    if (offset < 0 || offset + rect.height > height) {
      const viewport = scroller ?? win
      viewport.scrollBy(0, offset - height / 3)
    }
  }
  return () => {
    style.remove()
    win.CSS.highlights?.delete(key)
    const selection = doc.getSelection()
    if (selection?.rangeCount && selection.getRangeAt(0) === ranges[0]) selection.removeAllRanges()
  }
}

// CSS highlights leave the editable DOM and caret untouched.
export function markPrompts(doc: Document) {
  const win = doc.defaultView
  if (!win?.CSS.highlights || !win.Highlight) return
  const ranges: Range[] = []
  for (const field of doc.querySelectorAll('[data-field]')) {
    const walker = doc.createTreeWalker(field, NodeFilter.SHOW_TEXT)
    const nodes: Text[] = []
    let text = ''
    while (walker.nextNode()) {
      const node = walker.currentNode as Text
      if (node.parentElement?.closest('del')) continue
      text += node.data
      nodes.push(node)
    }
    for (const match of text.matchAll(/\[\[[\s\S]*?(?:\]\]|$)|\]\]/g)) {
      const range = doc.createRange()
      let start = match.index,
        end = start + match[0].length
      for (const node of nodes) {
        if (start >= 0 && start < node.length) range.setStart(node, start)
        if (end <= node.length) {
          range.setEnd(node, end)
          break
        }
        start -= node.length
        end -= node.length
      }
      ranges.push(range)
    }
  }
  if (!doc.getElementById('resume-prompts')) {
    const style = doc.createElement('style')
    style.id = 'resume-prompts'
    const colors = getComputedStyle(document.documentElement)
    style.textContent =
      '::highlight(resume-prompts){background-color:' +
      colors.getPropertyValue('--color-score-fair') +
      ';color:' +
      colors.getPropertyValue('--color-score-ink') +
      '}'
    doc.head.append(style)
  }
  win.CSS.highlights.set('resume-prompts', new win.Highlight(...ranges))
  return ranges.length
}
