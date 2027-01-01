import type { z } from 'zod'
import type { Rule, RuleSaved } from './learning.schemas.js'

export type RuleProblem = NonNullable<z.infer<typeof RuleSaved>['problem']>

const numbers =
  /[\p{N}%‰]|\b(?:zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|(?:thir|four|fif|six|seven|eigh|nine)teen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|tens|hundreds?|thousands?|millions?|billions?|trillions?|dozens?|scores? of|half|hal(?:ve[ds]?|ving)|thirds?|quarters?|twice|thrice|(?:doubl|tripl|trebl|quadrupl|quintupl)(?:e[ds]?|ing)|(?:two|three|four|five|six|seven|eight|nine|ten|hundred|thousand|many|multi)-?fold|percent|per cent)\b/iu
const titles =
  /\b(?:managers?|directors?|heads?|vps?|(?:vice )?presidents?|chiefs?|officers?|c[etpfom]os?|(?:co-?)?founders?|leaders?|engineers?|designers?|analysts?|consultants?|owners?|principals?|executives?|specialists?|coordinators?|interns?|recruiters?|developers?|programmers?|administrators?|architects?|scientists?|researchers?|strategists?|advis[eo]rs?|pms?|partners?|associates?|assistants?|supervisors?|accountants?|lawyers?|teachers?|nurses?|marketers?|technicians?|representatives?|entrepreneurs?|freelancers?|contractors?|trainees?|coach(?:es)?|(?:product|team|tech|technical|design|engineering|project|sales|marketing|group|squad|management|operations|data|research) leads?)\b/i
// Capitalised words a wording rule may need. Any other could be a name nobody told us about.
const plainCapitals = new Set(['AI', 'KPI', 'KPIs', 'OKR', 'OKRs', 'UX', 'UI', 'API', 'I'])
// Words that may open a sentence. A name can hide there, so any other opening is refused.
const openings = new Set(
  "a adapt add after all always an and any ask avoid be before begin bold both bring bullet bullets but change choose close combine concrete connect cut define describe do don't drop each emphasise emphasize end every existing experience explain favor favour finish focus follow for frame from give greet group headline headlines highlight if in include introduce invite it keep lead leave let limit link make match mention merge mirror move name never no not offer omit on only open opening order phrase place plain prefer preserve put refer reflect remove reorder rephrase replace restore retain reword rewrite say sentences set shorten show skip sound split start state stay stick stress suggest summaries summarise summarize summary tailor tell thank that the then these this those tie to treat trim try turn use verbs when where while with without wording words write".split(
    ' ',
  ),
)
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
/** The same, also for “Examples” when the name is “Example”. */
const names = (text: string, name: string) =>
  says(text, name) || says(plain(text).replace(/(\p{L}{2})s(?= |$)/gu, '$1'), name)

const words = (text: string) =>
  [...text.matchAll(/\p{L}[\p{L}\p{M}\p{N}]*(?:[’'][\p{L}]+)?/gu)].map(({ 0: word, index }) => ({
    word: word.replace(/’/g, "'"),
    // Nothing before it, or the end of a sentence.
    first: /(?:^|[.!?:]\s)\W*$/u.test(text.slice(0, index)),
  }))

/** Words this text writes only with capitals inside a sentence, so most likely names. */
export function properNames(texts: string[]) {
  // In a heading every word has a capital, which says nothing.
  const all = texts.map(words).filter((text) => {
    const capital = text.filter(({ word }) => /\p{Lu}/u.test(word))
    return capital.length * 2 <= text.length
  })
  const lower = new Set(all.flat().flatMap(({ word }) => (/\p{Lu}/u.test(word) ? [] : word)))
  return all.flat().flatMap(({ word, first }) => {
    const small = word.toLowerCase()
    const name = !first && /\p{Lu}/u.test(word) && !plainCapitals.has(word)
    return name && small.length > 1 && !lower.has(small) && !openings.has(small) ? [word] : []
  })
}

const withoutSuffix = (name: string) =>
  name.replace(/[\s,]+(?:gmbh|inc|ltd|llc|ag|se|sa|bv|plc|corp|co|limited)\.?$/i, '')
/** Whether a text names this company, with or without its legal form. */
export const namesCompany = (text: string, company: string) =>
  names(text, company) || names(text, withoutSuffix(company))
/** Names on a résumé heading, such as “Title, Employer · City”, and the name without its suffix. */
export function namesIn(heading: string) {
  const parts = heading.split(/[,;|·•()@/–—]|\s-\s|\bat\b/).map((part) => part.trim())
  return parts
    .flatMap((part) => [part, withoutSuffix(part)])
    .filter((part) => /\p{L}{2}/u.test(part) && !/^(?:remote|present|today|and|the)$/i.test(part))
}

/** The same names in one form each, to compare two headings. Dates are written in many ways. */
export const headingNames = (heading: string) =>
  new Set(
    namesIn(heading)
      .filter((name) => !/\b(?:19|20)\d{2}\b/.test(name))
      .map((name) => plain(withoutSuffix(name))),
  )

/** Whether an assistant wrote the rule, from the person's decisions or from Analyze LI Profile. */
export const isLearned = (origin: z.infer<typeof Rule>['origin']) =>
  origin === 'learned' || origin === 'peers'

/**
 * Why a rule cannot be kept, or nothing. The person may type what they like, except that a “keep”
 * rule may quote only words already in the résumé. A learned rule must also be free of numbers,
 * employers, job titles and unknown names. A sentence about the scores is a condition, such as “two
 * weeks a month on site”, so it may have a number and a kind of job, but no name either.
 */
export function ruleProblem(
  rule: Pick<z.infer<typeof Rule>, 'text' | 'kind' | 'origin'>,
  known: { employers: string[]; titles: string[]; names: string[]; resumes: string[] },
): RuleProblem | undefined {
  const { kind, origin } = rule
  const text = cleanRule(rule.text)
  if (text.length < 8 || text.length > 400) return 'length'
  const quotes = [...text.matchAll(quoted)].map((match) => match[1])
  const inResume = (quote: string) =>
    known.resumes.length > 0 && known.resumes.every((resume) => says(resume, quote))
  if (kind === 'keep' && !quotes.every(inResume)) return 'quote'
  const condition = origin === 'choice'
  if (!isLearned(origin) && !condition) return
  if (!condition && numbers.test(text)) return 'number'
  if (known.employers.some((name) => names(text, name))) return 'employer'
  if (!condition && titles.test(text)) return 'title'
  if (known.titles.some((title) => names(text, title))) return 'title'
  // Only a quote checked above may stay, and only in a “keep” rule.
  const outside = kind === 'keep' ? text.replace(quoted, 'quote') : text
  if (/[“”"„«»`‹›‚]|(?<!\p{L})['‘’]/u.test(outside)) return 'quote'
  if (known.names.some((name) => names(outside, name))) return 'name'
  for (const { word, first } of words(outside)) {
    if (!/\p{Lu}/u.test(word) || plainCapitals.has(word)) continue
    if (!first || !/^\p{Lu}[^\p{Lu}]*$/u.test(word) || !openings.has(word.toLowerCase()))
      return 'name'
  }
}
