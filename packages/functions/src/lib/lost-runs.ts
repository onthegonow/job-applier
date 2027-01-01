import type { Kysely } from 'kysely'
import type { DB } from '#job-db/schema.gen.js'
import type { SingletonServices } from '#pikku/function'

type Run = Pick<
  NonNullable<Awaited<ReturnType<NonNullable<SingletonServices['workflowService']>['getRun']>>>,
  'id' | 'workflow' | 'status' | 'error' | 'updatedAt'
>

/**
 * Workflows that change nothing outside the app, so `goOnWithLostRuns` may start them again. Most
 * ask an assistant for text, and `checkListings` only reads postings. `reviewApplication` makes the PDF and asks for the person's yes, which
 * it does once more. Filling in the form is other work, and is never started again. Text work that
 * is not here has a schedule of its own.
 */
const startedAgain: readonly string[] = [
  'checkListings',
  'compareRequirements',
  'extractRequirements',
  'fillSavedAnswers',
  'generateReviewedDocument',
  'keepApprovedLines',
  'learnFromChoices',
  'prepareMainResume',
  'readChoice',
  'readInterviewTranscript',
  'readWhoHires',
  'reviewApplication',
  'scoreChangedSearch',
  'scoreInterviewAnswers',
  'scoreJobs',
  'sortApprovedMessages',
  'suggestRules',
  'suggestSearch',
  'writeOutreachDrafts',
]
/** Work that takes the app down each time it runs must come to an end too. This many in a day. */
const mostLost = 3
const day = 24 * 3600_000
/** A run that failed longer ago is old news, for example after the app was closed. */
const window = 60 * 60_000
/** From Pikku's WorkflowStepLeaseExpiredError. A run keeps only the message. */
const lostWorker = 'lost its worker on every one of its'

/** How often this very work was lost, and whether a later run has it already. */
async function sameWork(db: Kysely<DB>, run: Run) {
  const since = new Date(run.updatedAt.getTime() - day).toISOString()
  return db
    .selectFrom('workflowRuns as run')
    .innerJoin('workflowRuns as each', (join) =>
      join.onRef('each.workflow', '=', 'run.workflow').onRef('each.input', '=', 'run.input'),
    )
    .where('run.workflowRunId', '=', run.id)
    .select((e) => [
      e.fn
        .countAll<number>()
        .filterWhere('each.status', '=', 'failed')
        .filterWhere('each.error', 'like', `%${lostWorker}%`)
        .filterWhere('each.updatedAt', '>', since)
        .as('lost'),
      e.fn
        .countAll<number>()
        .filterWhere('each.createdAt', '>', e.ref('run.createdAt'))
        .as('later'),
    ])
    .executeTakeFirstOrThrow()
}

const wasLost = ({ workflow, status, error }: Run) =>
  status === 'failed' && !!error?.message.includes(lostWorker) && startedAgain.includes(workflow)

/** Whether this lost run has to be started again: nobody did yet, and it was not lost too often. */
export async function needsStart(db: Kysely<DB>, run: Run) {
  if (!wasLost(run) || run.updatedAt.getTime() < Date.now() - window) return false
  const { lost, later } = await sameWork(db, run)
  return !later && lost <= mostLost
}

/**
 * Whether a failed run is no end: restarts of the app cut it off, and a new run does its work or
 * soon will. Say that it is still at work. False once it was lost too often, and for every failure
 * of its own, so those are shown.
 */
export async function goesOnByItself(db: Kysely<DB>, run: Run) {
  return wasLost(run) && (!!(await sameWork(db, run)).later || (await needsStart(db, run)))
}
