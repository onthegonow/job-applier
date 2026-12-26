import type { z } from 'zod'
import type { Rule, RuleSaved } from './learning.schemas.js'

export type RuleProblem = NonNullable<z.infer<typeof RuleSaved>['problem']>

const numbers =
  /[\p{N}%‰]|\b(?:zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|(?:thir|four|fif|six|seven|eigh|nine)teen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundreds?|thousands?|millions?|billions?|trillions?|dozens?|half|halve[ds]?|thirds?|quarters?|twice|double[ds]?|triple[ds]?|tenfold|percent|per cent)\b/iu
const titles =
  /\b(?:managers?|directors?|heads? of|vps?|(?:vice )?presidents?|chiefs?|officers?|c[etpfom]os?|(?:co-?)?founders?|leaders?|engineers?|designers?|analysts?|consultants?|owners?|principals?|executives?|specialists?|coordinators?|interns?|recruiters?|developers?|architects?|scientists?|strategists?|advis[eo]rs?|pms?|partners?|associates?|(?:product|team|tech|technical|design|engineering|project|sales|marketing|group|squad) leads?)\b/i
// Capitalised words a wording rule may need. Any other could be a name nobody told us about.
const plainCapitals = new Set(['AI', 'KPI', 'KPIs', 'OKR', 'OKRs', 'UX', 'UI', 'API', 'I'])
const quoted = /[“"„«]([^”"“»]*)[”"“»]/g

/** One line, with look-alike characters and invisible ones folded away. */
export const cleanRule = (text: string) =>
  text
    .normalize('NFKC')
    .replace(/\p{Cf}/gu, '')
    .replace(/[\p{Cc}\s]+/gu, ' ')
    .trim()

const plain = (text: string) =>
  cleanRule(text)
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
const says = (text: string, name: string) => {
  const words = plain(name)
  return words.length > 1 && (' ' + plain(text) + ' ').includes(' ' + words + ' ')
}

/** Names on a résumé heading, such as “Title, Employer · City”, and the name without its suffix. */
export function namesIn(heading: string) {
  const parts = heading.split(/[,;|·•()@/–—]|\s-\s|\bat\b/).map((part) => part.trim())
  return parts
    .flatMap((part) => [
      part,
      part.replace(/[\s,]+(?:gmbh|inc|ltd|llc|ag|se|sa|bv|plc|corp|co|limited)\.?$/i, ''),
    ])
    .filter((part) => /\p{L}{2}/u.test(part) && !/^(?:remote|present|today|and|the)$/i.test(part))
}

/**
 * Why a rule cannot be kept, or nothing. The person may type what they like, except that a “keep”
 * rule may quote only words already in the résumé. A learned rule must also be free of numbers,
 * employers, job titles and unknown names.
 */
export function ruleProblem(
  rule: Pick<z.infer<typeof Rule>, 'text' | 'kind' | 'origin'>,
  known: { employers: string[]; titles: string[]; resumes: string[] },
): RuleProblem | undefined {
  const { kind, origin } = rule
  const text = cleanRule(rule.text)
  if (text.length < 8 || text.length > 400) return 'length'
  const quotes = [...text.matchAll(quoted)].map((match) => match[1])
  const inResume = (quote: string) =>
    known.resumes.length > 0 && known.resumes.every((resume) => says(resume, quote))
  if (kind === 'keep' && !quotes.every(inResume)) return 'quote'
  if (origin !== 'learned') return
  if (numbers.test(text)) return 'number'
  if (known.employers.some((name) => says(text, name))) return 'employer'
  if (titles.test(text) || known.titles.some((title) => says(text, title))) return 'title'
  // Only a quote checked above may stay, and only in a “keep” rule.
  const outside = kind === 'keep' ? text.replace(quoted, 'quote') : text
  if (/[“”"„«»]/.test(outside)) return 'quote'
  for (const [word] of outside.matchAll(/(?<=[^.!?:\s]\s+)\p{Lu}[\p{L}\p{M}’'-]*/gu))
    if (!plainCapitals.has(word)) return 'name'
}
