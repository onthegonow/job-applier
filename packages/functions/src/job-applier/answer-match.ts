// Which earlier answer may go in which field, by the words of the two questions. No answer is read
// here. A rule that is unsure says no, because an empty field is better than a wrong one.
import type { z } from 'zod'
import type { AnswerRevision, Classification, FormKind } from '../schemas/forms/forms.schemas.js'

export type Kind = z.infer<typeof FormKind>
export type Level = z.infer<typeof Classification>
export type Revision = z.infer<typeof AnswerRevision>
type Answer = NonNullable<Revision['answer']>

export const clear = (text: string): string => text.replace(/\s+/g, ' ').trim()
export const normalize = (text: string): string =>
  clear(text.normalize('NFKC'))
    .replace(/[\s*：:]+$/, '')
    .toLowerCase()

const contactLabels = {
  residence:
    /^(?:home country|country of (?:current )?residence|current country|country (?:you (?:currently )?live in|of residency)|country where you live)$/,
  location:
    /^(?:(?:current )?location|(?:current )?city(?: and |, | ?& ?|\/)country|where are you (?:currently )?(?:based|located))$/,
  email:
    /^(?:(?:confirm|repeat|re-?enter|verify) (?:your )?)?(?:contact |personal |primary |preferred )?e-?mail(?:[ -]?address|-?adresse)?$/,
  phone:
    /^(?:contact |primary |personal |preferred )?(?:(?:cell|mobile|tele)?[ -]?phone|cell|mobile|telefon|handy)(?: ?number| ?no|nummer)?$|^contact number$/,
  linkedin:
    /^(?:(?:link|url) to )?(?:your )?linked-?in(?: public)?(?: profile| page| account)?(?: url| link| address)?$/,
  'first name': /^(?:legal |preferred |official )?(?:first|given) ?names?$|^(?:forename|vorname)$/,
  'last name': /^(?:legal |official )?(?:last|family) ?names?$|^(?:surname|nachname|familienname)$/,
  'full name':
    /^(?:(?:full |legal |full legal |complete )?name|first (?:name )?(?:and|&) last name|vor- und nachname|vollständiger name)$/,
  city: /^(?:current |home )?city$/,
  country: /^country$/,
  postcode: /^(?:post ?code|postal code|zip(?: code)?|postleitzahl)$/,
  'home address': /^(?:home )?address$/,
}
export type ContactKey = keyof typeof contactLabels

/** Which plain fact about the person a field asks for, however it is worded. */
export function contactKey(label: string): ContactKey | undefined {
  const bare = normalize(label)
    .replace(/\s*\((?:s|optional|required|legal|as (?:in|on|shown)[^)]*)\)/g, '')
    .replace(/[?.:*]+$/, '')
    .trim()
    .replace(
      /^(?:(?:what is|what’s|what's|please (?:provide|enter|select)|enter) )?(?:(?:your|the) )?/,
      '',
    )
  return (Object.keys(contactLabels) as ContactKey[]).find((key) => contactLabels[key].test(bare))
}

const consent =
  /\b(?:consent\w*|privacy|gdpr|acknowledg\w*|certify|attest\w*|agree(?: to|ment)?|terms (?:of|and|&)|declar(?:e|ation)|signature|i (?:hereby )?confirm|confirm that|newsletter|marketing (?:e-?mails?|messages|communications?)|talent (?:pool|community)|future (?:roles|opportunities)|einwillig\w*|datenschutz\w*)\b/i
/** More of what the law protects than `sensitive` names, as these can be answered in the app. */
const protectedTrait =
  /\b(?:hispanic|latin[oax]|transgender|lgbt\w*|orientation|marital|married|pregnan\w*|children|your age|how old|age (?:range|group)|(?:over|least) 18|18 (?:years|or older)|military|birth\w*)\b/i
const choice: Kind[] = ['checkbox', 'radio', 'select', 'multiselect']
/** What only the person answers, each time: a yes to the employer's text, or a private trait. */
export const leftToPerson = ({ kind, label, context }: Wording) =>
  consent.test(label) ||
  protectedTrait.test(label) ||
  (choice.includes(kind) && consent.test(context))

/** Fields about a referee or an emergency contact look just like the person's own. */
const someoneElse = ({ label, context }: Wording) =>
  /\b(?:referees?|references?|referrer|emergency|supervisor|manager|spouse|next of kin|agency)\b/i.test(
    label + ' ' + context,
  )
const ownContact = (asked: Wording) => (someoneElse(asked) ? undefined : contactKey(asked.label))

// What a question is about. Two questions are only ever the same when all of these agree, so
// "authorised to work" never answers "needs a visa", and pay now never answers pay wanted.
const subjects = {
  citizenship: /\b(?:citizen\w*|national(?:ity|ities)|staatsangeh\w*)\b/i,
  sponsorship: /\b(?:visas?|sponsor\w*|visum)\b/i,
  authorization:
    /\b(?:work authori[sz]\w*|(?:authori[sz]ed|entitled|eligible|permitted|allowed|right|permission) to work|work(?:ing)? permit|work eligibility|immigration|arbeitserlaubnis|aufenthalt\w*)\b/i,
  residence:
    /\b(?:residen\w+|home country|current country|country (?:where )?you (?:currently )?live)\b/i,
  relocation: /\b(?:relocat\w*|umzug|umziehen)\b/i,
  pay: /\b(?:salary|compensation|pay|remuneration|gehalt\w*|day rate|hourly rate)\b/i,
  start:
    /\b(?:start date|earliest start|start(?:ing)? (?:work|from)|available (?:to start|from)|availability|eintritt\w*)\b/i,
  notice: /\b(?:notice period|kündigungsfrist)\b/i,
  heard:
    /\b(?:(?:hear|heard|find out|found out|learn|learned|erfahren|gehört)\b.*\b(?:about|of|from|von)|where did you find|referral source|von uns gehört)\b/i,
  language: /\b(?:languages?|sprachen?|sprachkenntnisse|fluen\w+)\b/i,
  office: /\b(?:office|on-?site|hybrid|remote)\b/i,
  now: /\b(?:current(?:ly)?|present|most recent|aktuell\w*)\b/i,
  negative: /\b(?:not|without|unable|never|no longer)\b/i,
}
type Subject = keyof typeof subjects
/** What differs from one country to the next, also in an answer kept for every application. */
const ofCountry: Subject[] = ['sponsorship', 'authorization', 'relocation', 'pay', 'notice']
const byCountry: Subject[] = [...ofCountry, 'citizenship', 'residence']
/** What keeps its answer from one application to the next, though the question names the role. */
const lasting: Subject[] = [...byCountry, 'start', 'heard']

export type Wording = { label: string; context: string; kind: Kind }
/** A question as one application asked it. */
export type Asked = Wording & {
  jobId: string
  company: string
  /** Who the job is with where the company only posted it: '' when that is not known. */
  client?: string
  location: string
}

const subjectsOf = ({ label }: Wording) =>
  (Object.keys(subjects) as Subject[]).filter((name) => subjects[name].test(label))

const withEmployer =
  /\b(?:ever|previously|formerly|before|former)\b.*\b(?:work|employ|appl(?:y|ied)|interview|intern)\w*|\b(?:work|employ|appl(?:y|ied)|interview)\w*\b.*\b(?:before|previously|in the past)\b|\bformer employee\b|\b(?:know|related to|referred by)\b.*\b(?:anyone|someone|employee|who)\b/i
const aboutEmployer =
  /\bwhy (?:us|join|work|do you want|are you (?:interested|applying)|would you)\b|\b(?:this|our) (?:company|team|mission|product|organi[sz]ation)\b|\bjoin(?:ing)? (?:us|our)\b|\b(?:interest\w*|attract\w*|excit\w*|motivat\w*|appeal\w*|draws?)\b|\b(?:warum|motivation)\b/i
const aboutRole =
  /\b(?:this|the|our) (?:role|position|job|opportunity|vacancy|opening)\b|\bdiese\w* (?:stelle|position|rolle)\b|\b(?:good|great|right|strong|best|ideal) (?:fit|candidate|match)\b|\banything else\b|\badditional information\b/i

const companyName = (name: string) =>
  normalize(name)
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .replace(/ (?:gmbh|inc|llc|ltd|limited|ag|se|bv|corp|corporation|co)$/, '')
const named = (label: string, company: string) => {
  const name = companyName(company)
  return !!name && ` ${companyName(label)} `.includes(` ${name} `)
}

const alsoCalled: Record<string, string> = {
  ...{ usa: 'US', 'u.s.': 'US', 'u.s.a.': 'US', 'united states of america': 'US' },
  ...{ deutschland: 'DE', uk: 'GB', 'great britain': 'GB', england: 'GB', scotland: 'GB' },
  ...{ wales: 'GB', 'czech republic': 'CZ', holland: 'NL', 'the netherlands': 'NL' },
  ...{ turkey: 'TR', österreich: 'AT', schweiz: 'CH' },
}
let allCountries: { codes: Map<string, string>; pattern: RegExp } | undefined
/** Every country by its English name, and by a few others. Made when it is first needed. */
function countries() {
  if (allCountries) return allCountries
  const names = new Intl.DisplayNames(['en'], { type: 'region', fallback: 'none' })
  const codes = new Map<string, string>()
  const letters = [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ']
  for (const code of letters.flatMap((first) => letters.map((second) => first + second))) {
    const name = names.of(code)?.toLowerCase()
    if (name && !['EU', 'EZ', 'UN', 'ZZ', 'XA', 'XB'].includes(code) && !codes.has(name))
      codes.set(name, code)
  }
  // Retired codes, such as DD, have the name of today's.
  codes.set('germany', 'DE').set('france', 'FR').set('united kingdom', 'GB')
  for (const [name, code] of Object.entries(alsoCalled)) codes.set(name, code)
  const longestFirst = [...codes.keys()].sort((a, b) => b.length - a.length)
  const escaped = longestFirst.map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  const pattern = new RegExp(`(?<!\\p{L})(?:${escaped.join('|')})(?!\\p{L})`, 'giu')
  return (allCountries = { codes, pattern })
}
/** Places that job lists give without their country. */
const wellKnown: [RegExp, string][] = [
  [/\b(?:berlin|munich|münchen|hamburg|frankfurt|cologne)\b/i, 'DE'],
  [/\bamsterdam\b/i, 'NL'],
  [/\b(?:sf bay area|san francisco|new york|silicon valley)\b/i, 'US'],
  [/\bUS\b/, 'US'],
]
// DE and IN are Delaware and Indiana, but as often Germany and India. Those stay unknown.
const states = new Set(
  'AL AK AZ AR CA CO CT FL GA HI ID IL IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY DC'.split(
    ' ',
  ),
)
/** The country a place is in, when its text says so. */
export function countryOf(place: string): string | undefined {
  const parts = place
    .split(/[,|·;()/]|\s[-–]\s/)
    .map((part) => part.trim())
    .filter(Boolean)
  for (const part of [...parts].reverse()) {
    const code = countries().codes.get(part.toLowerCase().replace(/\s*\bremote\b\s*/, ''))
    if (code) return code
  }
  if (parts.length > 1 && states.has(parts.at(-1)!)) return 'US'
  return wellKnown.find(([pattern]) => pattern.test(place))?.[1]
}
/** The countries a question is about: those it names, or else the job's own. */
function countriesAsked({ label, context, location }: Asked) {
  const text = label + ' ' + context
  const found = [...text.matchAll(countries().pattern)].map(([name]) =>
    countries().codes.get(name.toLowerCase())!,
  )
  if (/\bUS\b/.test(text)) found.push('US')
  if (/\b(?:EU|European Union|EEA)\b/.test(text)) found.push('EU')
  if (found.length) return [...new Set(found)].sort().join()
  return countryOf(location)
}

function sameCountry(from: Asked, to: Asked) {
  const country = countriesAsked(to)
  return !!country && country === countriesAsked(from)
}
/** An answer that the person kept for every application goes to this question wherever it is asked. */
const keptFor = ({ asked, revision }: Source, target: Target) =>
  asked.id === target.id &&
  revision.scope === 'global' &&
  (asked.jobId === target.jobId ||
    !subjectsOf(target).some((subject) => ofCountry.includes(subject)) ||
    sameCountry(asked, target))

/** Whether an answer to `from` may be offered for `to`, given that both ask the same. */
export function carries(from: Asked, to: Asked): boolean {
  if (someoneElse(from) !== someoneElse(to)) return false
  const key = ownContact(to)
  const sameFact = !!key && key === ownContact(from)
  const about = subjectsOf(to)
  if (!sameFact && subjectsOf(from).join() !== about.join()) return false
  if (from.jobId === to.jobId) return true
  if (key === 'residence' || (!key && about.some((subject) => byCountry.includes(subject))))
    if (!sameCountry(from, to)) return false
  if (sameFact || about.some((subject) => lasting.includes(subject))) return true
  if (aboutRole.test(from.label) || aboutRole.test(to.label)) return false
  const ofEmployer = [from, to].some(
    ({ label, company }) =>
      withEmployer.test(label) || aboutEmployer.test(label) || named(label, company),
  )
  // The same agency posts for many clients. Why the person wants to work at one is no answer for
  // the next, but whether they applied through that agency before is.
  const earlier = [from, to].some(({ label }) => withEmployer.test(label))
  const employerOf = ({ company, client }: Asked) =>
    companyName(earlier ? company : (client ?? company))
  const employer = employerOf(to)
  return !ofEmployer || (!!employer && employerOf(from) === employer)
}

/** Whether two questions have the same words, whatever each employer is called. */
export function sameQuestion(a: Asked, b: Asked): boolean {
  const plain = ({ label, company }: Asked) => {
    const text = companyName(label)
    return named(label, company) ? ` ${text} `.replace(` ${companyName(company)} `, ' us ') : text
  }
  const [one, two] = [plain(a).trim(), plain(b).trim()]
  // A short one, such as "Title" or "Start date", means something else beside another field.
  const short = one.split(' ').length < 3
  return !!one && one === two && (!short || normalize(a.context) === normalize(b.context))
}

/** The two parts of a name. Not `sure` when it has more than two words. */
export function splitName(name: string) {
  const words = clear(name).split(' ')
  if (words.length < 2 || name.includes(',')) return
  const particle = words.findIndex(
    (word, i) =>
      i > 0 && /^(?:van|von|de|del|della|di|da|dos|du|la|le|bin|ibn|al|ter|zu)$/i.test(word),
  )
  return {
    first: words[0],
    last: words.slice(particle > 0 ? particle : -1).join(' '),
    sure: words.length === 2,
  }
}
/** City and country of a place written as "City, Country". */
export function splitPlace(place: string) {
  const parts = place.split(',').map((part) => part.trim())
  const country = parts.at(-1)!
  return parts.length > 1 && countries().codes.has(country.toLowerCase())
    ? { city: parts[0], country }
    : undefined
}

export const secrets =
  /\b(?:password|passphrase|pin code|captcha|session token|access token|api key|recovery code|social security|ssn|passport number|driver'?s? licen[cs]e number|bank account|credit card|security code|one.time code)\b/i
export const sensitive =
  /\b(?:disability|gender|sex(?:ual orientation)?|pronouns|ethnicity|race|racial|veteran|birth date|date of birth|medical history|health status|diagnosis|religion|criminal record)\b/i
export const personalValue =
  /[\w.+-]+@[\w.-]+\.[a-z]{2,}|(?:\+\d{1,3}[- .]?)?(?:\d[- .()]?){9,15}|\b[A-Za-z0-9_.-]{64,}\b/i

export const safeAnswerValue = (value: unknown, level: Level): boolean =>
  typeof value === 'string' &&
  Boolean(value.trim()) &&
  !secrets.test(value) &&
  !sensitive.test(value) &&
  (level === 'contact' || !personalValue.test(value))

export function usableAnswer(answer: unknown, level: Level): answer is Answer {
  const values = Array.isArray(answer) ? answer : [answer]
  return values.length > 0 && values.every((value) => safeAnswerValue(value, level))
}

const countryCode = (name: string) => countries().codes.get(normalize(name))
const sameOption = (option: string, value: string) =>
  normalize(option) === normalize(value) ||
  (!!countryCode(option) && countryCode(option) === countryCode(value))

/** The answer as this field takes it, or nothing when it does not fit there. */
export function compatible(
  { kind, level, options }: { kind: Kind; level: Level; options: string[] },
  answer: Revision['answer'],
): Answer | undefined {
  if (!usableAnswer(answer, level)) return
  const many = kind === 'multiselect' || kind === 'checkbox'
  const values = Array.isArray(answer) ? answer : [answer]
  if (!many && values.length > 1) return
  const [value] = values
  if (kind === 'number' && !Number.isFinite(Number(value))) return
  if (kind === 'date' && !/^\d{4}-\d\d-\d\d$/.test(value)) return
  if (kind === 'email' && !value.includes('@')) return
  if (options.length) {
    const listed = values.map((each) => options.find((option) => sameOption(option, each)))
    if (!listed.every((option): option is string => !!option)) return
    return many ? listed : listed[0]
  }
  if (many) return values
  return kind === 'url' && /^(?:[\w-]+\.)+[a-z]{2,}(?:\/|$)/i.test(value)
    ? 'https://' + value
    : value
}

/** A question of the form to fill. */
export type Target = Asked & { id: string; level: Level; options: string[] }
/** An answer the person gave before, with the question it was given to. Newest first in a list. */
export type Source = { asked: Target; revision: Revision }
/** Approved answers disagree, or a name could be split in two ways. */
export type Look = 'differs' | 'name' | null
export type Choice = {
  from: 'approved' | 'resume' | 'draft'
  answer: Answer
  source?: Source
  /** Why the person has to look at it by itself, if so. */
  look: Look
}
export type Contact = Partial<Record<ContactKey, string>>

/** Parts of what one contact field holds, for a form that asks for them separately. */
function partOf(
  key: ContactKey,
  known: (key: ContactKey) => string | undefined,
): { text: string; look: Look } | undefined {
  const sure = (text: string | undefined) => (text ? { text, look: null } : undefined)
  if (key === 'first name' || key === 'last name') {
    const name = splitName(known('full name') ?? '')
    if (!name) return
    return { text: key === 'first name' ? name.first : name.last, look: name.sure ? null : 'name' }
  }
  if (key === 'full name') {
    const [first, last] = [known('first name'), known('last name')]
    return sure(first && last && first + ' ' + last)
  }
  if (key === 'city' || key === 'country') return sure(splitPlace(known('location') ?? '')?.[key])
  return
}

/** Whether earlier answers may go in this field at all. */
export const fillable = (target: Target) =>
  !['blocked', 'sensitive'].includes(target.level) &&
  target.kind !== 'file' &&
  !leftToPerson(target)

/** Whether this answer could go in the field, once somebody says that both questions ask the same. */
export const couldFill = ({ asked, revision }: Source, target: Target) =>
  carries(asked, target) && !!compatible(target, revision.answer)

/**
 * The best earlier answer for a field: one that was approved, then the top of the résumé, then the
 * person's own draft for another job. `mapped` is the saved question that the assistant found to
 * ask the same. Every rule above holds for that one too.
 */
export function chooseAnswer(
  target: Target,
  sources: Source[],
  contact: Contact,
  mapped?: string,
): Choice | undefined {
  if (!fillable(target)) return
  const key = ownContact(target)
  const same = ({ asked }: Source) =>
    key ? key === ownContact(asked) : asked.id === target.id || sameQuestion(asked, target)
  const usable = sources.filter(
    (source) => keptFor(source, target) || carries(source.asked, target),
  )
  const from = (state: 'approved' | 'draft'): Choice | undefined => {
    const own = usable.filter(({ revision }) => revision.state === state)
    const fitting = (wanted: (source: Source) => boolean) =>
      own.filter(wanted).flatMap((source) => {
        const answer = compatible(target, source.revision.answer)
        return answer ? [{ source, answer }] : []
      })
    const [kept] = fitting((source) => keptFor(source, target))
    if (kept) return { from: state, ...kept, look: null }
    const exact = fitting(same)
    const found = exact.length ? exact : fitting(({ asked }) => asked.id === mapped)
    if (found.length) {
      const answers = new Set(found.map(({ answer }) => JSON.stringify(answer)))
      const differs = state === 'approved' && answers.size > 1
      return { from: state, ...found[0], look: differs ? 'differs' : null }
    }
    if (!key) return
    let source: Source | undefined
    const part = partOf(key, (each) => {
      const holder = own.find(({ asked }) => ownContact(asked) === each)
      source ??= holder
      return typeof holder?.revision.answer === 'string' ? holder.revision.answer : undefined
    })
    const answer = part && compatible(target, part.text)
    return answer ? { from: state, source, answer, look: part.look } : undefined
  }
  const approved = from('approved')
  if (approved) return approved
  if (key) {
    const text = contact[key]
    const part = text ? { text, look: null } : partOf(key, (each) => contact[each])
    const answer = part && compatible(target, part.text)
    if (answer) return { from: 'resume', answer, look: part.look }
  }
  return from('draft')
}
