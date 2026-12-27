import { isIn, matchesRole } from './job-search.js'
import type { ScoringProfile } from './scout.js'

type Lead = {
  title: string
  company: string
  location: string
  details: Record<string, string>
}

// Company and title signals are estimates, never evidence for a reviewed score.
export function preliminaryScore(
  { title, company, location, details }: Lead,
  profile: ScoringProfile,
  roles: string[],
) {
  if (!profile.weights || !profile.markets || !profile.priority) return null
  const { weights, markets, priority } = profile
  const tags = (details.industry ?? '').split(',').map((s) => s.trim())
  const pharma =
    /pharma|farmacéut|drug discovery|pharmacy|pharmacie/i.test(title + ' ' + company) ||
    /^(GSK|Ipsen|Roche|Veeva Systems|Johnson & Johnson Innovative Medicine|Gilead Sciences|Genentech|Amgen|Merck|Androlabs®|Clinigen|IQVIA|Suvoda|CluePoints|Galderma|MENARINI Group|Shionogi Europe|Lifebit|Dotmatics|Komodo Health|Revolution Medicines)$/i.test(
      company,
    )
  if (pharma) tags.push('Pharmaceuticals')
  if (/robotics/i.test(company + ' ' + title)) tags.push('Robotics')
  const AI =
    /\b(AI|ML|LLM|GenAI|agentic|automation|workflow[s]?|regulatory|QMS|clinical data|document generation)\b/i.test(
      title,
    )
  const senior =
    /\b(sr|senior|lead|principal|staff|director|head|vp|president|founding|group)\b/i.test(title)
  const wanted = matchesRole(title, roles)
  const adjacent =
    /marketing|treasury|insurance|billing|sports medicine|trauma|training|supply chain|spine|endovascular/i.test(
      title,
    )
  // The finer signals suit only a person who listed their priority sectors. For anyone else a
  // title either is a role they look for or it is not.
  const estimated = !wanted
    ? 2
    : !priority.length
      ? 4
      : adjacent
        ? 2
        : AI
          ? senior || pharma
            ? 5
            : 4
          : senior
            ? 4
            : 3
  const fit = /^[1-5]$/.test(details.fit) ? Number(details.fit) : estimated
  const city = Object.keys(markets).find((key) => isIn(location, key))
  const market =
    city ??
    (/san francisco|san mateo|san bruno|redwood city|palo alto|pleasanton|foster city|san jose|emeryville|alameda/i.test(
      location,
    )
      ? 'SF Bay Area'
      : /rubí|sant vicenç|badalona|cornellà|sant cugat/i.test(location)
        ? 'Barcelona'
        : /^United States$/i.test(location)
          ? 'US remote'
          : /^(EU|European Union|Europe)$/i.test(location)
            ? 'EU remote'
            : /remote/i.test(details.workplace)
              ? 'Remote' in markets
                ? 'Remote'
                : 'Restricted remote'
              : 'Other')
  return Math.round(
    (weights.fit * fit) / 5 +
      weights.network * Number(Number(details.direct) > 0) +
      weights.priority * Number(tags.some((tag) => priority.includes(tag) && tag !== 'Series A')) +
      weights.location * (markets[market] ?? 0),
  )
}
