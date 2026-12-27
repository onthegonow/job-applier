// An invented person. The template has the shape of one set up by hand: a sheet of fixed height, a
// header of fixed height, and styles that find separate lines by their slot.
const slot = (n: number) => `<span data-field="t${n}"></span>`
const jobs = [5, 4, 2, 2, 3] as const
let next = 16
const articles = jobs.map((bullets) => {
  const [title, company, about, dates] = [next++, next++, next++, next++].map(slot)
  const list = Array.from({ length: bullets }, () => `<li>${slot(next++)}</li>`).join('')
  return `<article><div class="role"><div><strong>${title}</strong> ${company} <span>${about}</span></div><div>${dates}</div></div><ul>${list}</ul></article>`
})
const earlier = Array.from(
  { length: 7 },
  () => `<li><strong>${slot(next++)}</strong>${slot(next++)}</li>`,
).join('')
const closing = Array.from({ length: 71 - next + 1 }, () => `<p>${slot(next++)}</p>`).join('')

export const template = `<!doctype html><html lang="en"><meta charset="UTF-8"><title>Résumé</title><style>
@page{size:letter;margin:0} *{box-sizing:border-box} html,body{margin:0;width:816px;font:11px/1.35 Arial,sans-serif}
.page{width:816px;height:1056px;padding:20px 50px;display:flex;flex-direction:column;gap:6px} .page>*{flex-shrink:0}
header{height:86px;display:grid;grid-template-columns:1fr auto} .details{text-align:right;white-space:nowrap}
h1{margin:0;font-size:26px} p,ul{margin:0} .links{display:flex;gap:12px} .role{display:flex;justify-content:space-between}
.page>p>[data-field],.address>[data-field]{display:block} .page>p>br,.address>br{display:none}
@media print{body{overflow:hidden}}</style><body><section class="page">
<header><div class="heading"><h1>${slot(1)}</h1><div class="headline">${slot(2)}</div>
<div class="links"><a href="mailto:x">${slot(3)}</a><a href="https://x/">${slot(4)}</a><a href="https://x/">${slot(5)}</a></div></div>
<div class="details"><div><a href="tel:1">${slot(6)}</a> ${slot(7)}</div><div><a href="tel:1">${slot(8)}</a></div>
<div>${slot(9)}</div><div class="address">${slot(10)}<br>${slot(11)}</div></div></header>
<p>${slot(12)}<br>${slot(13)}<br>${slot(14)}</p><h2>${slot(15)}</h2>${articles.join('')}<ul>${earlier}</ul>${closing}</section></body></html>`

export const fields: Record<string, string> = Object.fromEntries(
  Array.from({ length: 71 }, (_, i) => [`t${i + 1}`, `Invented line ${i + 1} end`]),
)
Object.assign(fields, {
  t1: 'Zoë Exämple',
  t3: 'zoe@example.org',
  t4: 'zoe.example.com',
  t5: 'network.example.net/in/exaemple',
  t6: '+1 555 0100',
  t8: '',
  t10: 'Beispielstraße 1,',
  t11: '10000 Example City',
  t20: 'Ran the back-office for “Smith & Søn” – 40\u00a0% less effort · 3 → 1 hours, <checked> by the finance office and '.repeat(
    2,
  ),
  t22: '',
  t20b5: 'An added bullet\nwith a second line',
})
