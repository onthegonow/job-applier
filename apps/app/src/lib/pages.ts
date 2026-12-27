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
