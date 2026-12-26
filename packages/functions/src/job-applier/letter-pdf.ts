import { permitsLetter } from './tracker.js'
import type { SingletonServices } from '../application-types.js'
import type { z } from 'zod'
import { JobState, type TrackerRow } from './tracker.schemas.js'
import { LetterPdfTicket } from './letter.schemas.js'
import { missingLetterPdf } from './letters.js'

type Db = SingletonServices['kysely']
type Runs = Pick<NonNullable<SingletonServices['workflowRunService']>, 'listRuns'>
type Logger = SingletonServices['logger']
type Ticket = z.infer<typeof LetterPdfTicket>
type Services = Pick<SingletonServices, 'kysely' | 'logger' | 'catalogSheets'>
export async function completedLetters(db: Db, id?: string) {
  let query = db.selectFrom('jobApplierApplications').select(['jobId', 'dataJson'])
  if (id) query = query.where('jobId', '=', id)
  return (await query.execute()).filter((row) => {
    const job = JobState.parse(JSON.parse(row.dataJson))
    return !job.applied && job.status !== 'Applied' && job.completed.includes('letter')
  })
}

async function missingPdfs({ kysely, logger, catalogSheets }: Services, id?: string) {
  const tickets: Ticket[] = []
  for (const { jobId } of await completedLetters(kysely, id)) {
    try {
      const ticket = missingLetterPdf(jobId)
      if (ticket && (await permitsLetter(catalogSheets, jobId))) tickets.push(ticket)
    } catch (error) {
      logger.warn('Cover letter PDF could not be checked for job ' + jobId, error)
    }
  }
  return tickets
}

type Again = 'never' | 'when-finished'
const work = (input: Ticket, again: Again) => ({
  workflow: 'refreshLetterPdf' as const,
  key: 'letter-pdf:' + revision(input),
  again,
  input,
})

/** After a save or a completed step. The same revision may be rendered again once its run ended. */
export const savedLetterPdf = async (services: Services, id: string) =>
  (await missingPdfs(services, id)).map((ticket) => work(ticket, 'when-finished'))

/**
 * At launch. The checked step and the saved letter say which PDFs should exist, so a save
 * that never reached its workflow start shows up here. A failed run is not started again.
 */
export async function missingLetterPdfs(
  services: Services & Pick<SingletonServices, 'workflowRunService'>,
) {
  const pending = await missingPdfs(services)
  if (!pending.length) return []
  const runs = services.workflowRunService && (await letterPdfRuns(services.workflowRunService))
  return pending.map((ticket) =>
    work(ticket, runs?.get(revision(ticket)!)?.status === 'completed' ? 'when-finished' : 'never'),
  )
}

const revision = (input: unknown) => {
  const ticket = LetterPdfTicket.safeParse(input).data
  return ticket && ticket.id + ':' + ticket.version
}

/** The newest run of each letter revision, by `id:version`. */
export async function letterPdfRuns(runs: Runs) {
  type Run = Awaited<ReturnType<Runs['listRuns']>>[number]
  const newest = new Map<string, Run>()
  for (const run of await runs.listRuns({ workflowName: 'refreshLetterPdf', limit: 500 })) {
    const key = revision(run.input)
    if (key && !newest.has(key)) newest.set(key, run)
  }
  return newest
}

const ended = ['completed', 'failed', 'cancelled']

/**
 * A PDF on disk always wins. A missing one is only pending while a run is working on it.
 * With its run ended, removed or never started, it shows as failed and a save starts it again.
 */
export async function letterPdfStates(
  jobs: z.infer<typeof TrackerRow>[],
  runs: Runs | undefined,
  logger: Logger,
) {
  if (!runs || !jobs.some((job) => job.letterPdf === 'pending')) return jobs
  try {
    const newest = await letterPdfRuns(runs)
    return jobs.map((job) => {
      const ticket = job.letterPdf === 'pending' ? missingLetterPdf(job.id) : undefined
      const run = ticket && newest.get(revision(ticket)!)
      return ticket && (!run || ended.includes(run.status))
        ? { ...job, letterPdf: 'failed' as const }
        : job
    })
  } catch (error) {
    logger.warn('Cover letter PDF history could not be read.', error)
    return jobs
  }
}
