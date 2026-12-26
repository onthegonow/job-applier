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
