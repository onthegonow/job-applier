// The finished letter that a new one starts from, so that the person's own wording stays as it is.
import type { Kysely } from 'kysely'
import type { z } from 'zod'
import type { DB } from '#job-db/schema.gen.js'
import { savedLetter } from '../learning/letter-lines.js'
import { readDraft } from './letters.js'
import type { BaseLetter, OutlineKey } from './outline.schemas.js'
import { jobApplierPaths } from './storage.js'
import { trackedJobs } from './tracked-jobs.js'
import { SubmissionSnapshot } from './tracker.schemas.js'

const SentLetter = SubmissionSnapshot.pick({ region: true, letter: true })
const finished = (text = '') => !!text.trim() && !/\[\[|\]\]/.test(text)

/**
 * The newest letter for the same region that the person submitted with another job. Without one, the
 * newest that they accepted or edited, in the same region if there is one there.
 */
export async function baseLetter(
  db: Kysely<DB>,
  { id, region }: z.infer<typeof OutlineKey>,
  paths = jobApplierPaths(),
): Promise<z.infer<typeof BaseLetter> | undefined> {
  const side = region === 'EU' ? 'eu' : 'us'
  const jobs = await trackedJobs(db)
    .leftJoin('jobApplierSubmissions as s', 's.jobId', 'j.jobId')
    .select(['s.submittedAt', 's.snapshotJson'])
    .where('j.jobId', '!=', id)
    .execute()
  const letters = await Promise.all(
    jobs.map(async ({ jobId, title, company, submittedAt, snapshotJson }) => {
      const from = `${title}, ${company}`
      const sent = snapshotJson && SentLetter.parse(JSON.parse(snapshotJson))
      if (sent && sent.region === side && finished(sent.letter))
        return { text: sent.letter, from, order: 2, at: Date.parse(submittedAt!) }
      const saved = await savedLetter(db, jobId, paths)
      const text = readDraft(jobId, paths).current?.text
      if (!saved?.approvedMs.length || !text || !finished(text)) return []
      return { text, from, order: Number(saved.region === side), at: Math.max(...saved.approvedMs) }
    }),
  )
  const [best] = letters.flat().sort((a, b) => b.order - a.order || b.at - a.at)
  return best && { text: best.text, from: best.from }
}
