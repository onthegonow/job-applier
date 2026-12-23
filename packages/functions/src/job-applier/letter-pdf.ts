import { permitsLetter } from './tracker.js'
import type { SingletonServices } from '../application-types.js'
import { JobState } from './tracker.schemas.js'
import { claimLetterPdf } from './letters.js'

type Db = SingletonServices['kysely']
export async function completedLetters(db: Db, id?: string) {
  let query = db.selectFrom('jobApplierApplications').select(['jobId', 'dataJson'])
  if (id) query = query.where('jobId', '=', id)
  return (await query.execute()).filter((row) => {
    const job = JobState.parse(JSON.parse(row.dataJson))
    return !job.applied && job.status !== 'Applied' && job.completed.includes('letter')
  })
}

// The checked step is the durable intent. Reconcile it against the actual file
// after restarts, including a crash between committing a save and starting Pikku.
export async function pendingLetterPdfs(
  { kysely, logger, catalogSheets }: Pick<SingletonServices, 'kysely' | 'logger' | 'catalogSheets'>,
  id?: string,
) {
  const tickets = []
  for (const { jobId } of await completedLetters(kysely, id)) {
    try {
      const ticket = await claimLetterPdf(jobId, !!id)
      if (ticket && (await permitsLetter(catalogSheets, jobId))) tickets.push(ticket)
    } catch {
      logger.warn('Cover letter PDF queued for recovery for job ' + jobId)
    }
  }
  return tickets
}
