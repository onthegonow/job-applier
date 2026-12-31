// What a cover letter adds to the approved lines (`approved-lines.ts`): its sentences,
// which ones the person took back, and which are about the employer it went to.
import { digest } from '../job-applier/storage.js'
import type { Db } from './learning-store.js'
import { namesCompany, properNames } from './rule-check.js'

export const oneLine = (text: string) => text.replace(/\s+/gu, ' ').trim()

const greeting = /^(?:dear|hello|hi|to whom)\b/iu
/**
 * The whole sentences of a letter as they stand in it. A greeting, a closing and a signature are
 * none: they are too short, or do not end like a sentence.
 */
export const sentencesOf = (letter: string) =>
  letter
    .split('\n')
    .flatMap((line) =>
      Array.from(new Intl.Segmenter('en', { granularity: 'sentence' }).segment(line), (part) =>
        part.segment.trim(),
      ).filter(
        (text) =>
          /[.!?]["'”’)]*$/u.test(text) && text.split(/\s+/u).length > 3 && !greeting.test(text),
      ),
    )

const common = new Set(
  'a an and any all are as at be both but by can for from has have how in into is it its more most no not of on or other our such than that the their this to us we well who will with within you your ability able comfortable demonstrated excellent experience experienced familiar familiarity good great have highly including knowledge plus preferred prior proven record relevant required skill skills solid strong strongly track understand understanding use used using work worked working year years'.split(
    ' ',
  ),
)
/** The words that say what a sentence is about, without their endings. */
const topics = (text: string) =>
  new Set(
    text
      .normalize('NFKC')
      .toLowerCase()
      .split(/[^\p{L}\p{N}+#]+/u)
      .filter((word) => word.length > 1 && !common.has(word))
      .map((word) =>
        word.length > 4
          ? word.replace(/ies$/u, 'y').replace(/(?:ments?|ings?|ers?|ed|es|ly|al|s|e)$/u, '')
          : word,
      ),
  )
/** Whether one sentence is most likely the other one, reworded: they share about half their words. */
export function reworded(one: string, other: string) {
  const [a, b] = [topics(one), topics(other)]
  const shared = [...a].filter((word) => b.has(word)).length
  return shared >= 4 && (2 * shared) / (a.size + b.size) >= 0.45
}

/** The key of a sentence among the lines of its job. A field of a résumé never looks like it. */
export const sentenceKey = (text: string) => 'letter:' + digest(text).slice(0, 16)

export const side = (region: 'US' | 'EU') => (region === 'EU' ? ('eu' as const) : ('us' as const))

/**
 * Records what an edit of a letter did to approved wording: a sentence that was removed or reworded
 * is taken back, and one that is there again is not.
 */
export async function recordLetterEdit(db: Db, before: string, after: string) {
  const [old, now] = [before, after].map((text) => sentencesOf(text).map(oneLine))
  const added = now.filter((text) => !old.includes(text))
  const removed = old.filter((text) => !now.includes(text))
  if (added.length)
    await db.deleteFrom('jobApplierLetterWordingGone').where('text', 'in', added).execute()
  if (!removed.length) return
  // While they type, most sentences are unfinished ones that nobody approved.
  const approved = await db
    .selectFrom('jobApplierApprovedLines')
    .select('text')
    .distinct()
    .where('section', '=', 'sentence')
    .where('text', 'in', removed)
    .execute()
  if (approved.length)
    await db
      .insertInto('jobApplierLetterWordingGone')
      .values(approved.map(({ text }) => ({ text, goneMs: Date.now() })))
      .onConflict((c) => c.column('text').doUpdateSet({ goneMs: Date.now() }))
      .execute()
}

type Employer = { company: string; product: string | null; summary: string | null }
/**
 * Whether a sentence names the employer it was written to, or something that only the description of
 * that employer names, such as its product. `own` is the person's résumé: a name in it is theirs too.
 */
export function aboutEmployer(text: string, employer: Employer, own: string) {
  if (namesCompany(text, employer.company)) return true
  const described = [employer.product, employer.summary].filter((each) => each !== null)
  return properNames(described).some((name) => namesCompany(text, name) && !namesCompany(own, name))
}
