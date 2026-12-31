// The person's one yes to employers' privacy and data storage terms: which fields ask only for
// that, which option says yes, and whether the person gave it. A rule that is unsure says no, so
// the field stays with the person.
import type { Kysely } from 'kysely'
import type { DB } from '#job-db/schema.gen.js'
import { compatible, normalize, type Kind, type Level, type Wording } from './answer-match.js'

type Db = Kysely<DB>
type Field = Wording & { options: string[] }

const choices: Kind[] = ['checkbox', 'radio', 'select', 'multiselect']

/** A yes to any of these is not a yes to a privacy policy. A field that mixes them is left alone. */
const somethingElse = [
  /\b(?:marketing|newsletters?|promotion\w*|advertis\w*|job alerts?|mailing list|sms|text messages?|whatsapp|werb\w*)\b/i,
  /\b(?:third[ -]part(?:y|ies)|partners|other (?:companies|employers|organi[sz]ations|businesses)|sell|sold|dritte\w*)\b/i,
  /\b(?:background|criminal|credit|reference|drug|medical|employment) (?:and \w+ )?(?:checks?|screenings?|tests?|history|verification)\b|\bpolygraph\b|\bcontact (?:my|your) (?:references|(?:current |former |previous )?employers?)\b/i,
  /\b(?:certif\w*|attest\w*|true|truthful\w*|accura\w*|correct|falsif\w*|misrepresent\w*|omissions?|wahrheit\w*|richtigkeit)\b/i,
  /\b(?:waiv\w*|releas\w*|liab\w*|indemnif\w*|arbitrat\w*|class action|jury|disputes?|e-?sign\w*|signature|unterschrift)\b/i,
  /(?<!\b(?:privacy|protection|storage|retention|processing) )\bterms\b(?! of (?:(?:the|this|our|its|your) )?(?:(?!use\b|service\b)\w+ )?(?:privacy|data)\b)/i,
  /\b(?:conditions|nutzungsbedingungen|agb|at[- ]will|non-?compete|non-?disclosure|confidentiality|code of conduct|cookies?|job (?:description|requirements))\b|\b(?:user|candidate|applicant|service|licen[cs]e|legal|customer) agreement\b/i,
  /\b(?:employment (?:agreement|contract|relationship)|conditions? of employment|offer of employment)\b/i,
  /\b(?:recordings?|biometric\w*|automated (?:\w+ )?(?:decision\w*|processing)|artificial intelligence|ai)\b/i,
  /\breceiv\w* (?:\w+ ){0,3}(?:e?-?mails?|communications?|messages?|updates?|news|notifications?|offers?|calls?)\b|\btalent (?:community|network)\b/i,
  // With the employer's own group it is still the employer.
  /\bshar(?:e|ed|ing) (?:\w+ ){0,4}with (?!(?:\w+ ){0,3}(?:affiliat|group|subsidiar|hiring|recruit))/i,
  /\b(?:special categor\w*|sensitive (?:personal )?(?:data|information)|health|disabilit\w*|ethnic\w*|racial|gender|genetic)\b/i,
  /\b(?:agree|consent|confirm|want|wish|ready|authori[sz]e)\b[^.]{0,30}\bto submit\b|^submit\b/i,
]
/** The opposite of a yes, or a way out of one. */
const refusal =
  /\b(?:i|if you|please) (?:do not|don['’]t)\b|\b(?:i|do you) (?:hereby )?(?:object|decline|refuse|withdraw|withhold|revoke)\b|\bobjections?\b|\b(?:opt(?:ing)?[ -]?out|nicht einverstanden)\b|\b(?:please|want|like) (?:\w+ ){0,3}(?:delete|erase|remove)\b/i
/** A question about the person's own work with data protection. */
const experience =
  /^(?:how|what|which|why|describe|tell|explain|list|rate|do you have|have you (?!read|reviewed|seen))\b|\b(?:experience (?:with|in|of)|years|familiar|knowledge of|worked (?:with|on))\b/i

const notice =
  /\b(?:privacy|data (?:protection|privacy|processing|retention|storage|policy))\b|\bgdpr\b|datenschutz/i
const noticeText =
  /\b(?:privacy|data (?:protection|privacy|processing|retention|storage)|gdpr)(?:[ -]+\w+){0,2}[ -]+(?:policy|policies|notice|statement|declaration|terms|agreement|information)\b|datenschutz(?:erklärung|hinweis\w*|bestimmung\w*|richtlinie\w*|information\w*)/i
const personalData =
  /\b(?:my|your|personal|applicants?|candidate|application|recruit\w+)(?:['’]s)? (?:\w+ )?(?:data|information|details)\b|\b(?:my|your) (?:application|profile|cv|r[eé]sum[eé]|file|documents)\b|\bpersonenbezogen\w*|\bmeine\w* (?:daten|bewerbung\w*)\b/i
const dataUse =
  /\b(?:process\w*|stor(?:e|es|ed|ing|age)|retain\w*|retention|keep\w*|kept|hold\w*|collect\w*|sav(?:e|ed|ing)|us(?:e|ed|ing)|transfer\w*|verarbeit\w*|speicher\w*|gespeichert|aufbewahr\w*)\b/i
const assent =
  /\b(?:consent\w*|agree\w*|accept\w*|acknowledg\w*|underst(?:and|ood)|read|confirm\w*|permission|permit|allow|authori[sz]e|(?:may|can) we|einwillig\w*|zustimm\w*|stimme|einverstanden|gelesen|akzeptier\w*)\b/i
/** A label that is only a title or a bare yes, so that the text beside it says what is asked. */
const titleOnly =
  /^(?:(?:i|we|you|please|the|to|and|of|for|my|your|our|have|read|privacy|data|personal|gdpr|dsgvo|applicant|candidate|recruitment|protection|policy|notice|statement|consent|agree(?:ment)?|accept|acknowledg\w*|confirm(?:ation)?|retention|storage|processing|datenschutz\w*|einwilligung\w*|yes)\b[\s&/,.:!-]*)+$/i

/**
 * Whether a field asks for nothing but a yes to a privacy policy, or to the processing, storing or
 * keeping of the applicant's data, also for later roles. The one place that decides this.
 */
export function asksPrivacyTerms({ kind, label, context, options }: Field): boolean {
  if (!choices.includes(kind)) return false
  const title = normalize(label)
  const all = [label, context, ...options].join(' \n ')
  if (somethingElse.some((other) => other.test(all)) || refusal.test(label + ' \n ' + context))
    return false
  if (experience.test(title)) return false
  // The text beside another question may mention the policy. That does not make it this question.
  const bare = titleOnly.test(title)
  const asked = bare ? [label, context, ...options].join(' \n ') : label
  if (bare && noticeText.test(label)) return true
  if (!assent.test(asked)) return false
  return (
    noticeText.test(asked) ||
    (dataUse.test(asked) && (personalData.test(asked) || (bare && notice.test(asked))))
  )
}

const yes =
  /^(?:yes|ja|oui|sí|ok|i (?:hereby )?(?:agree|accept|consent|acknowledge|confirm|understand|have read|authori[sz]e|give)|agreed?|accept(?:ed)?|acknowledged?|confirm(?:ed)?|consent(?:ed)?|understood|einverstanden|ich (?:stimme|willige|habe|akzeptiere|bin einverstanden))\b/i
const notWhole =
  /\b(?:no|not|never|don['’]t|decline|refuse|without|except|unless|only|but|nein|nicht|nur|kein\w*)\b/i

/** The yes this field takes, when it asks only for this and exactly one of its options says so. */
export function privacyAnswer(field: Field & { level: Level }) {
  if (['blocked', 'sensitive'].includes(field.level) || !asksPrivacyTerms(field)) return
  const { kind, label } = field
  const options = field.options.filter((option) => option.trim())
  // One checkbox by itself has no options. It is ticked.
  if (!options.length)
    return kind === 'checkbox' ? compatible({ ...field, options }, 'Yes') : undefined
  const says = options.filter(
    (option) =>
      (yes.test(option.trim()) && !notWhole.test(option)) ||
      (kind === 'checkbox' && options.length === 1 && normalize(option) === normalize(label)),
  )
  return says.length === 1 ? compatible({ ...field, options }, says[0]) : undefined
}

/** Whether the person agreed, once and for every application. Nobody has until they say so. */
export async function readPrivacyTerms(db: Db) {
  const row = await db
    .selectFrom('jobApplierFormPreferences')
    .select(['privacyTerms', 'updatedMs'])
    .executeTakeFirst()
  return { agreeToPrivacyTerms: !!row?.privacyTerms, changedAt: row?.updatedMs ?? null }
}

/** Saying the same again keeps the moment when it was first said. */
export async function savePrivacyTerms(db: Db, agree: boolean) {
  const { agreeToPrivacyTerms, changedAt } = await readPrivacyTerms(db)
  if (changedAt !== null && agreeToPrivacyTerms === agree) return
  const row = { privacyTerms: agree ? 1 : 0, updatedMs: Date.now() }
  await db
    .insertInto('jobApplierFormPreferences')
    .values({ id: 1, ...row })
    .onConflict((c) => c.column('id').doUpdateSet(row))
    .execute()
}
