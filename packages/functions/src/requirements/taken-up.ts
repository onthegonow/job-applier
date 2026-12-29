// Which jobs have their requirements read without anyone pressing the button: the ones the person
// works on, and only where nothing they have already is in the way.
import type { SingletonServices } from '#pikku/function'
import { automationRefusal } from '../providers/settings.js'
import { readReview } from '../job-applier/assessment.js'
import { hasCopy } from '../job-applier/drafts.js'
import { readDraft } from '../job-applier/letters.js'
import { getReviewedRequirements, hasOwnOrder } from '../job-applier/requirements.js'
import { applicationFolder, jobApplierPaths, pathExists } from '../job-applier/storage.js'
import { submitted } from '../job-applier/submission.js'
import { readTracker } from '../job-applier/tracker.js'
import { previewMode } from '../lib/preview.js'
import { join } from 'node:path'
import { extractionWork, readExtraction } from './extraction-run.js'

type Services = Pick<
  SingletonServices,
  'kysely' | 'catalogSheets' | 'workflowService' | 'workflowRunService'
>
type Extraction = Awaited<ReturnType<typeof readExtraction>>

/** How often one version of a posting is read before only the person can ask again. */
const mostTries = 3

/** Only what stopped from outside goes on by itself. An answer that was wrong twice stays failed. */
async function goesOn({ workflowRunService }: Services, view: Extraction) {
  const { jobId, sourceHash, code, resumeAt, problem } = view
  const cutOff = /lost its worker/.test(problem ?? '')
  const limitOver = code === 'quota' && (resumeAt ?? 0) < Date.now()
  if (!workflowRunService || !(cutOff || limitOver)) return false
  const { workflow, key } = extractionWork(jobId, sourceHash)
  const runs = await workflowRunService.listRuns({ workflowName: workflow, status: 'failed' })
  const tries = runs.filter(({ input }) => {
    const posting = input as { jobId?: string; sourceHash?: string }
    return extractionWork(posting.jobId ?? '', posting.sourceHash ?? '').key === key
  })
  return tries.length < mostTries
}

/** Whether the person has an assessment, citations or an order for the requirements shown now. */
async function hasReviewWork({ kysely }: Services, jobId: string) {
  const documents = ['us', 'eu', 'us-main', 'eu-main', 'eu-enterprise', 'letter'] as const
  const saved = documents.some((document) => {
    const { review, citations } = readReview({ jobId, document })
    return !!review || !!citations.length
  })
  if (saved || hasOwnOrder(jobId)) return true
  return !!(await kysely
    .selectFrom('jobApplierResumeEvidence')
    .select('jobId')
    .where('jobId', '=', jobId)
    .executeTakeFirst())
}

/** Whether a reading is missing that may start by itself. */
export async function readingDue(services: Services, view: Extraction) {
  if (previewMode() || automationRefusal()) return false
  if (view.state === 'done' || view.state === 'working') return false
  if (view.state === 'failed' && !(await goesOn(services, view))) return false
  // Requirements of an earlier posting are out of date, whatever was made with them.
  const { status } = await getReviewedRequirements(services.catalogSheets, view.jobId)
  return status === 'stale' || !(await hasReviewWork(services, view.jobId))
}

const over = /withdrawn|rejected|closed|archived/i

/** Jobs with a résumé, a letter or an application of their own that can still be sent. */
export async function takenUpJobs({ kysely, catalogSheets }: Services, paths = jobApplierPaths()) {
  const { jobs } = await readTracker(kysely, catalogSheets)
  return jobs
    .filter((job) => job.downloaded && !job.hiddenFromTracker && !submitted(job))
    .filter(({ status }) => !over.test(status))
    .map(({ id }) => id)
    .filter(
      (id) =>
        hasCopy(paths.root, 'us', id) ||
        hasCopy(paths.root, 'eu', id) ||
        pathExists(join(applicationFolder(id, paths), 'review.json')) ||
        !!readDraft(id, paths).current?.text.trim(),
    )
}

/** Has the requirements read right after this answer. The schedule finds a job this misses. */
export async function readRequirementsSoon(
  { schedulerService, logger }: Pick<SingletonServices, 'schedulerService' | 'logger'>,
  jobId: string,
) {
  try {
    await schedulerService?.scheduleRPC(1, 'askForRequirements', { jobId })
  } catch (error) {
    logger.warn('The requirements are read at the next check.', error as Error)
  }
}
