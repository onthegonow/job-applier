// The letter that was last generated for a job, beside the one that is saved.
import type { SingletonServices } from '../application-types.js'
import type { LetterDraft } from './letters.js'

type Db = SingletonServices['kysely']
type Written = {
  draft: LetterDraft
  reused?: { text: string; from: string }[]
  /** Its sentences that adapt an approved one, and that one. */
  adapted?: { text: string; from: string; earlier?: string }[]
}
export type GeneratedLetter = Written & { run: string; open: boolean }

export async function generatedLetter(db: Db, jobId: string): Promise<GeneratedLetter | undefined> {
  const row = await db
    .selectFrom('jobApplierGeneratedLetters')
    .select(['runId', 'letterJson', 'open'])
    .where('jobId', '=', jobId)
    .executeTakeFirst()
  return row && { ...(JSON.parse(row.letterJson) as Written), run: row.runId, open: !!row.open }
}

export async function keepGeneratedLetter(
  db: Db,
  jobId: string,
  { run: runId, open, ...written }: GeneratedLetter,
) {
  const row = { runId, open: open ? 1 : 0, letterJson: JSON.stringify(written) }
  await db
    .insertInto('jobApplierGeneratedLetters')
    .values({ jobId, ...row })
    .onConflict((c) => c.column('jobId').doUpdateSet(row))
    .execute()
}
