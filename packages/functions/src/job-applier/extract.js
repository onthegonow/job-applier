const clean = (s) => s.replace(/\s+/g, ' ').trim()
const normalized = (s) =>
  clean(s)
    .toLowerCase()
    .replace(/[‘’]/g, "'")
    .replace(/[:.\s]+$/, '')
const core =
  /^(?:(?:minimum |basic |key |essential |required |your |professional |candidate |job |role |skills and |skills & |minimum job |desired candidate )?(?:requirements|qualifications|experience|skills and experience|skills|qualifications and skills|requirements and qualifications)|what (?:we look for|we(?:'re| are) looking for|we (?:need|want) to see|you(?:'ll)? (?:need|bring)(?: to the table)?|it takes)|who you are|your (?:background|profile|experience)|must[ -]haves?|education and\/or experience|you may be a strong fit if you|how you operate|skills profile)$/
const bonus =
  /^(?:nice[ -]to[ -]haves?|bonus(?: points.*)?|(?:additional )?(?:preferred|desirable|optional)(?: qualifications| experience| requirements| skills)?|we(?:'ll| will) be especially excited if you|ways to stand out.*|extra credit.*|what sets you apart)$/
const stop =
  /^(?:why\b|how we work|what (?:success|we offer|you['’]ll do|you will do)|interviewing|benefits|perks|compensation|equal opportunity|about |physical |responsibilities|key responsibilities|total rewards|the role|how to apply|our offer|salary|[“"]friends of|apply now)/
export function collect(article) {
  const lines = []
  let nodes = []
  function end(list = false) {
    const text = clean(nodes.map((n) => n.data).join(''))
    if (text) lines.push({ nodes, text, list })
    nodes = []
  }
  function walk(node, inside = false) {
    if (node.nodeType === 3) {
      nodes.push(node)
      return
    }
    if (node.nodeType !== 1) return
    const tag = node.tagName?.toUpperCase()
    const item = tag === 'LI'
    const boundary = item || (!inside && /^(P|DIV|H[1-6]|BR|UL|OL|HR)$/.test(tag))
    if (boundary) end(inside)
    for (const child of node.childNodes) walk(child, item || inside)
    if (boundary) end(item)
  }
  walk(article)
  end()
  return lines
}
export function extract(lines) {
  let group = '',
    listed = false,
    skills = false
  const seen = new Set(),
    results = []
  for (const line of lines) {
    const t = normalized(line.text)
    if (!line.list && t === 'skills' && results.length) {
      group = ''
      continue
    }
    if (!line.list && (core.test(t) || bonus.test(t))) {
      group = bonus.test(t) ? 'preferred' : 'core'
      skills = t === 'skills profile'
      listed = false
      continue
    }
    if (!line.list && (listed || stop.test(t))) {
      group = ''
      continue
    }
    if (!group) continue
    if (line.list) listed = true
    if (!line.list && (skills ? !line.text.includes(':') : line.text.endsWith(':'))) continue
    if (seen.has(t) || !t) continue
    seen.add(t)
    const optional =
      /would be (?:a |an )?(?:distinct )?(?:advantage|plus)|nice to have|^preferred\b/.test(t)
    results.push({ ...line, group: optional ? 'preferred' : group, number: results.length + 1 })
  }
  return results
}
