// The matches between a line and a requirement that the person removed. They are kept by wording, so
// one counts wherever that wording stands, and whenever the matches are made again.
import { requirementId } from '../job-applier/requirements.js'
import type { Db } from './learning-store.js'

type Requirement = { id: string; text: string }
/** Two postings can give one requirement an ID each, and the text alone gives a third. */
const idsOf = ({ id, text }: Requirement) => [...new Set([id, requirementId(text)])]

/** Says whether the person removed this requirement from any of these wordings. */
export async function removedMatches(db: Db) {
  const rows = await db
    .selectFrom('jobApplierRemovedMatches')
    .select(['text', 'requirementId'])
    .execute()
  const removed = new Set(rows.map((row) => JSON.stringify([row.text, row.requirementId])))
  /** Without its text, a requirement is known by its ID alone. */
  return (texts: Iterable<string>, { id, text: words }: { id: string; text?: string }) =>
    [...texts].some((text) =>
      (words === undefined ? [id] : idsOf({ id, text: words })).some((each) =>
        removed.has(JSON.stringify([text, each])),
      ),
    )
}

export async function removeMatch(db: Db, text: string, requirement: Requirement) {
  await db
    .insertInto('jobApplierRemovedMatches')
    .values(idsOf(requirement).map((id) => ({ text, requirementId: id, removedMs: Date.now() })))
    .onConflict((c) => c.doNothing())
    .execute()
}
/** Takes a removal back. The matches themselves were never deleted. */
export async function restoreMatch(db: Db, text: string, requirement: Requirement) {
  await db
    .deleteFrom('jobApplierRemovedMatches')
    .where('text', '=', text)
    .where('requirementId', 'in', idsOf(requirement))
    .execute()
}
