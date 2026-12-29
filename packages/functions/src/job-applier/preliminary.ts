import { hasTerm, isIn, matchesRole } from './job-search.js'
import type { JobSearch } from './onboarding.schemas.js'
import type { ScoringProfile } from './scout.js'

type Lead = {
  title: string
  company: string
  location: string
  details: Record<string, string>
}

// An estimate from the person's own search, never evidence for a reviewed score.
export function preliminaryScore(
  { title, company, location, details }: Lead,
  profile: ScoringProfile,
  { roles, industries, keywords, exclude }: Omit<JobSearch, 'targets'>,
) {
  if (!profile.weights || !profile.markets || !profile.priority) return null
  const { weights, markets, priority } = profile
  const industry = details.industry ?? ''
  const tags = industry.split(',').map((s) => s.trim())
  const text = [title, company, industry].join(' ')
  const estimated = !matchesRole(title, roles, exclude)
    ? 2
    : hasTerm(text, [...industries, ...keywords])
      ? 5
      : 4
  const fit = /^[1-5]$/.test(details.fit) ? Number(details.fit) : estimated
  const city = Object.keys(markets).find((key) => isIn(location, key))
  // Some labels are only in a scoring profile the person wrote. Without them, remote is remote.
  const wide = /^United States$/i.test(location)
    ? 'US remote'
    : /^(EU|European Union|Europe)$/i.test(location)
      ? 'EU remote'
      : null
  const market =
    city ??
    (wide && wide in markets
      ? wide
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
