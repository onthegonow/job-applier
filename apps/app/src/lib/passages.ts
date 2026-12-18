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
export function paint(root: HTMLElement, text: string, passages: Passage[]) {
  const doc = root.ownerDocument
  const win = doc.defaultView
  if (!win?.CSS.highlights || !win.Highlight) return
  const key = 'job-evidence'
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
  win.CSS.highlights.set(key, new win.Highlight(...ranges))
  return () => {
    win.CSS.highlights.delete(key)
  }
}
