// What a cover letter adds to the approved lines (`approved-lines.ts`): its sentences, when the
// person approved them, which ones they took back, and which are about the employer it went to.
import { readDraft } from '../job-applier/letters.js'
import { digest, jobApplierPaths, savedAt } from '../job-applier/storage.js'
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
/** The words that say what a requirement or a sentence is about, without their endings. */
export const topics = (text: string) =>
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

/** When the person said yes to exactly this letter. Undefined when they did not. */
async function acceptedAt(db: Db, jobId: string, text: string) {
  const row = await db
    .selectFrom('jobApplierDocumentComments')
    .select((e) => e.fn.max('atMs').as('atMs'))
    .where('jobId', '=', jobId)
    .where('document', '=', 'letter')
    .where('kind', '=', 'accept')
    .where('textAfter', '=', text)
    .executeTakeFirst()
  return row?.atMs == null ? undefined : Number(row.atMs)
}

/**
 * The saved letter, its sentences, and when it was approved: accepted, written or edited by the
 * person. Null without a letter.
 */
export async function savedLetter(db: Db, jobId: string, paths = jobApplierPaths()) {
  const { current, file } = readDraft(jobId, paths)
  if (!current?.text.trim()) return null
  return {
    region: current.region === 'EU' ? ('eu' as const) : ('us' as const),
    sentences: [...new Set(sentencesOf(current.text).map(oneLine))],
    approvedMs: [
      await acceptedAt(db, jobId, current.text),
      current.edited ? savedAt(file) : undefined,
    ].filter((at) => at !== undefined),
  }
}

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
