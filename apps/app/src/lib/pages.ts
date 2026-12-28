/**
 * The first text of a résumé that its page does not show, or shows cut off. The PDF is refused for
 * the same reasons, in `mac-pdf-script.ts` and `drafts.ts`.
 */
export function misfit(doc: Document, fields: Record<string, string>) {
  const page = doc.querySelector<HTMLElement>('.page')
  const header = doc.querySelector('header')
  if (!page || !header) return null
  const slots = new Map(
    Array.from(page.querySelectorAll<HTMLElement>('[data-field]'), (el) => [el.dataset.field, el]),
  )
  const found = (kind: 'missing' | 'overflow', text: string | null) => {
    const line = (text ?? '').replace(/\s+/g, ' ').trim()
    return { kind, text: line.length > 60 ? line.slice(0, 60).trimEnd() + '…' : line }
  }
  for (const [id, text] of Object.entries(fields))
    if (text.trim() && slots.get(id)?.textContent !== text.replace(/\r\n?/g, '\n'))
      return found('missing', text)
  const wide = Array.from(
    page.querySelectorAll('li,.heading,.details,.links,article,header,section,p'),
  )
    .filter((el) => el.scrollWidth > el.clientWidth + 1)
    .find((el, i, all) => !el.contains(all[i + 1] ?? null))
  if (wide) {
    // The blocks around a long line grow with it and move their other text, so the block's widest
    // text is the one to name.
    const width = (el: Element) => el.getBoundingClientRect().width
    const [line] = Array.from(slots.values())
      .filter((el) => wide.contains(el))
      .sort((a, b) => width(b) - width(a))
    return found('overflow', (line ?? wide).textContent)
  }
  const box = page.getBoundingClientRect()
  const top = header.getBoundingClientRect()
  for (const el of slots.values()) {
    if (!el.textContent?.trim()) continue
    // Words only: the space at the end of a full line hangs over the edge and shows nothing.
    const range = doc.createRange()
    const texts = doc.createTreeWalker(el, NodeFilter.SHOW_TEXT)
    const lines: DOMRect[] = []
    for (let text = texts.nextNode() as Text | null; text; text = texts.nextNode() as Text | null)
      for (const word of text.data.matchAll(/\S+/g)) {
        range.setStart(text, word.index)
        range.setEnd(text, word.index + word[0].length)
        // WebKit on macOS 15 also gives an empty box at the end of the line before the word.
        lines.push(...[...range.getClientRects()].filter((box) => box.width > 0))
      }
    if (!lines.length) return found('missing', el.textContent)
    const end = header.contains(el)
      ? top.bottom
      : page.matches('[data-flow]')
        ? Infinity
        : box.bottom
    if (
      lines.some(
        (line) =>
          line.left < box.left - 1 ||
          line.right > box.right + 1 ||
          line.top < box.top - 1 ||
          line.bottom > end + 1,
      )
    )
      return found('overflow', el.textContent)
  }
  return header.scrollHeight > header.clientHeight + 1
    ? found('overflow', header.textContent)
    : null
}

const papers = { A4: [210 / 25.4, 297 / 25.4], Letter: [8.5, 11] } as const

/**
 * How many printed pages a résumé made by the app fills. Pages break as in `mac-pdf-script.ts`: at
 * a whole paragraph or bullet, with the headings above it. Null for one set up by hand.
 */
export function printedPages(doc: Document, html: string): number | null {
  const page = doc.querySelector<HTMLElement>('.page[data-flow]')
  const size = /@page\{size:(A4|Letter);margin:\.6in \.7in/.exec(html)?.[1]
  if (!page || !size) return null
  const [width, paper] = papers[size as keyof typeof papers]
  page.style.width = width * 96 + 'px'
  const height = (paper - 1.2) * 96
  const blocks = Array.from(page.querySelectorAll('header,h2,.heading,p,li'), (el) => {
    const { top, bottom } = el.getBoundingClientRect()
    return { top, bottom, leads: el.matches('h2,.heading') }
  })
  let pages = 1
  let start = blocks[0]?.top ?? 0
  blocks.forEach(({ bottom }, i) => {
    if (bottom - start <= height + 1) return
    while (i > 0 && blocks[i - 1].leads) i--
    if (blocks[i].top <= start) return
    start = blocks[i].top
    pages++
  })
  return pages
}
