import { interviewing } from '../../../../packages/functions/src/job-applier/application-status'
import type { Job } from './tracker'

type Listing = Pick<
  Job,
  | 'title'
  | 'location'
  | 'companyId'
  | 'compensation'
  | 'cells'
  | 'ageAtCapture'
  | 'applied'
  | 'status'
>
export const roles = ['pm', 'senior', 'head', 'director', 'sales', 'other'] as const
export type Role = (typeof roles)[number]

export function roleOf(title: string): Role {
  if (/\bhead of (?:\w+ ){0,2}product\b/i.test(title)) return 'head'
  if (/\bdirector\b/i.test(title) && /\bproduct\b/i.test(title)) return 'director'
  if (/\b(product manager|pm)\b/i.test(title)) {
    if (/\b(sr|senior)\b/i.test(title)) return 'senior'
    if (/\b(lead|principal|staff|group|vp)\b/i.test(title)) return 'other'
    return 'pm'
  }
  if (/\b(sales|account executive)\b/i.test(title)) return 'sales'
  return 'other'
}

function marketOf(location: string) {
  const name = location.trim()
  if (
    /^(?:sf bay area|san francisco|san jose|san mateo|palo alto|mountain view|sunnyvale|berkeley|santa clara|oakland|menlo park|redwood city|san francisco bay area)(, (?:ca|california|usa|united states))*$/i.test(
      name,
    )
  )
    return 'sf-bay-area'
  if (/^(?:greater )?london(?: area)?(?:, (?:uk|england|united kingdom))*$/i.test(name))
    return 'London'
  return name
}

export const workplaces = ['remote', 'hybrid', 'onsite', 'officeDays', 'unknown'] as const
export function workplaceOf(value: string) {
  if (/\bhybrid\b/i.test(value)) return 'hybrid'
  if (/\b(?:\d+|one|two|three|four|five) office days?\b/i.test(value)) return 'officeDays'
  if (/\bon[ -]?site\b|\bin[ -]office\b/i.test(value)) return 'onsite'
  if (/^(?:fully |100% )?remote\b/i.test(value)) return 'remote'
  return 'unknown'
}

type Band = {
  currency: string
  basis: 'total' | 'base' | 'equity' | 'unspecified'
  level: string
  low: number
  high: number
}
export function payBands(value: string): Band[] {
  const text = value.replace(/,/g, '').trim()
  if (
    /\b(?:hourly|monthly|weekly|per (?:hour|month|week|day)|daily)\b|\/\s*(?:h|hr|mo|day|wk)\b/i.test(
      text,
    )
  )
    return []
  const currencies = new Set(
    (text.toUpperCase().match(/\b(?:USD|GBP|EUR|CAD|AUD|CHF)\b|[€£]/g) ?? []).map((c) =>
      c === '€' ? 'EUR' : c === '£' ? 'GBP' : c,
    ),
  )
  if (!currencies.size && text.includes('$')) currencies.add('USD')
  const [currency] = currencies
  if (currencies.size !== 1) return []
  const basis = /\b(total|ote|tc)\b/i.test(text)
    ? 'total'
    : /\bbase\b/i.test(text)
      ? 'base'
      : /\bequity\b/i.test(text)
        ? 'equity'
        : 'unspecified'
  const pattern =
    /(\d+(?:\.\d+)?)\s*(k)?\s*(?:[-–—]|to)\s*(?:(?:USD|GBP|EUR|CAD|AUD|CHF)\s*)?[$€£]?(\d+(?:\.\d+)?)\s*(k)?/gi
  const bands: Band[] = []
  for (const part of text.split(/\s*[/;]\s*/)) {
    const level = part.match(/\bL\d+\b/i)?.[0].toUpperCase() ?? ''
    for (const [, a, ak, b, bk] of part.matchAll(pattern)) {
      const low = Number(a) * (ak || (bk && Number(a) < 1000) ? 1000 : 1)
      const high = Number(b) * (bk ? 1000 : 1)
      if (low >= 1000 && high >= low && high < 10000000)
        bands.push({ currency, basis, level, low, high })
    }
  }
  // Ambiguous ranges should never give one job extra weight in the same median.
  return new Set(bands.map((b) => b.level)).size === bands.length ? bands : []
}

const day = 86400000
function dateOnly(date: Date) {
  return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate())
}
function postingDate(entered: string, age: string) {
  const raw = entered.trim()
  const captured = Date.parse(/^\d{4}-\d{2}-\d{2}$/.test(raw) ? raw : raw + ' UTC')
  if (!Number.isFinite(captured)) return
  const match = age
    .trim()
    .match(/^(?:reposted\s+)?(\d+)\s*(minute|min|hour|hr|day|week|month|[hdwm])s?(?:\s+ago)?$/i)
  if (!match) return
  const unit = match[2].toLowerCase()
  const days = unit === 'month' ? 30 : unit.startsWith('w') ? 7 : unit.startsWith('d') ? 1 : 0
  return captured - Number(match[1]) * days * day
}

// Older rows also hold a plain "Interview", and any capitalisation.
const lower = (statuses: readonly string[]) => new Set(statuses.map((s) => s.toLowerCase()))
const replies = lower([...interviewing, 'Interview', 'Rejected'])
// A recruiter can write first, so an interview stage alone does not show an application was sent.
const reached = lower(['Applied', 'Offer', 'Negotiating', 'Rejected', 'Interviewing', 'Interview'])

export function classify(job: Listing) {
  const { cells, status } = job
  // The tracker projection keeps these source fields in its original column order.
  const workplace = cells[8] ?? ''
  const entered = cells[13] ?? ''
  const lastResponse = cells[20] ?? ''
  const response = cells[21] ?? ''
  const outcome = replies.has(status.toLowerCase())
  const applied = !!job.applied.trim() || reached.has(status.toLowerCase())
  const replied =
    outcome ||
    !!lastResponse.trim() ||
    (!!response.trim() &&
      !/^(?:no(?: response| reply)?|pending|none|n\/a|waiting|awaiting response|—|-)$/i.test(
        response.trim(),
      ))
  return {
    role: roleOf(job.title),
    market: marketOf(job.location),
    company: job.companyId,
    workplace: workplaceOf(workplace),
    applied,
    replied: applied && replied,
    posted: postingDate(entered, job.ageAtCapture ?? ''),
    bands: payBands(job.compensation ?? ''),
  }
}
type Classified = ReturnType<typeof classify>

function median(values: number[]) {
  const sorted = values.sort((a, b) => a - b)
  return (sorted[Math.floor((values.length - 1) / 2)] + sorted[Math.floor(values.length / 2)]) / 2
}
function ranges(jobs: Classified[]) {
  const groups = new Map<string, (Band & { role: Role; market: string })[]>()
  for (const { role, market, bands } of jobs)
    for (const band of bands) {
      const key = JSON.stringify([role, market, band.currency, band.basis, band.level])
      const list = groups.get(key) ?? []
      list.push({ ...band, role, market })
      groups.set(key, list)
    }
  return [...groups.values()]
    .map((list) => ({
      ...list[0],
      count: list.length,
      low: median(list.map((b) => b.low)),
      high: median(list.map((b) => b.high)),
    }))
    .sort((a, b) => b.currency.localeCompare(a.currency) || b.high - a.high)
}

export function summarize(jobs: Classified[], today = new Date()) {
  const now = dateOnly(today)
  const monday = now - ((today.getDay() + 6) % 7) * day
  const weeks = Array.from({ length: 6 }, (_, i) => ({
    start: monday - (5 - i) * 7 * day,
    count: 0,
  }))
  const locations = new Map<string, number>()
  for (const job of jobs) {
    const posted = job.posted
    if (posted !== undefined && posted <= now) {
      const index = Math.floor((posted - weeks[0].start) / (7 * day))
      if (weeks[index]) weeks[index].count++
    }
    locations.set(job.market, (locations.get(job.market) ?? 0) + 1)
  }
  const mix = workplaces.map((key) => ({
    key,
    count: jobs.filter((j) => j.workplace === key).length,
  }))
  return {
    total: jobs.length,
    companies: new Set(jobs.map((j) => j.company)).size,
    paid: jobs.filter((j) => j.bands.length).length,
    applied: jobs.filter((j) => j.applied).length,
    replies: jobs.filter((j) => j.replied).length,
    mix,
    weeks,
    markets: [...locations].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])),
    bands: ranges(jobs),
  }
}
