import { BadRequestError } from '#pikku/error'
import { editApplication } from '../../job-applier/submission.js'
import { permitsLetter } from '../../job-applier/tracker.js'
import { pikkuSessionlessFunc } from '#pikku/function'
import {
  buildRegionalResumes,
  checkApplication,
  logApplicationAttempt,
  prepareApplication,
} from '../../job-applier/applications.js'
import { verifiedLetterExport } from '../../job-applier/letters.js'
import {
  ApplicationReviewOutput,
  AttemptInput,
  AttemptOutput,
  BuildResumeInput,
  BuildResumeOutput,
  JobInput,
  LetterExportOutput,
  PrepareInput,
} from '../../schemas/applications/application-cli.schemas.js'

export const buildResumeSnapshot = pikkuSessionlessFunc({
  description: 'Build private résumé snapshots from verified regional masters.',
  input: BuildResumeInput,
  output: BuildResumeOutput,
  func: async (_, { region }) => ({ files: await buildRegionalResumes(region) }),
})

export const inspectApplicationPreparation = pikkuSessionlessFunc({
  description: 'Prepare a local application packet for inspection.',
  input: PrepareInput,
  output: ApplicationReviewOutput,
  func: async ({ catalogSheets, kysely }, { id, region }) =>
    editApplication(kysely, id, async () =>
      prepareApplication(id, region, undefined, await permitsLetter(catalogSheets, id)),
    ),
})

export const checkLocalApplication = pikkuSessionlessFunc({
  description: 'Verify the last reviewed local application and its saved résumé.',
  input: JobInput,
  output: ApplicationReviewOutput,
  func: async (_, { id }) => checkApplication(id),
})

export const checkLocalLetter = pikkuSessionlessFunc({
  description: 'Verify the exact cover letter accompanying a checked application.',
  input: JobInput,
  output: LetterExportOutput,
  func: async (_, { id }) => {
    const { region } = await checkApplication(id)
    return verifiedLetterExport(id, region)
  },
})

export const recordLocalAttempt = pikkuSessionlessFunc({
  description: 'Record a pending local application attempt for a reviewed PDF hash.',
  input: AttemptInput,
  output: AttemptOutput,
  func: async ({ kysely }, { id, approvedHash }) => ({
    result: await editApplication(kysely, id, () => logApplicationAttempt(id, approvedHash)),
  }),
})

export const confirmLocalReceipt = pikkuSessionlessFunc({
  description:
    'Read the observed submission receipt from standard input and confirm the pending attempt.',
  input: AttemptInput,
  output: AttemptOutput,
  func: async ({ logger }, { id, approvedHash }, { rpc }) => {
    process.stdin.setEncoding('utf8')
    let receipt = ''
    for await (const part of process.stdin) {
      receipt += part
      if (receipt.length > 32_000)
        throw new BadRequestError('The receipt exceeds 32,000 characters.')
    }
    const result = await logApplicationAttempt(id, approvedHash, receipt)
    if (result === 'submitted')
      await rpc
        .startWorkflow('reconcileApplications', {})
        .catch(() =>
          logger.warn('The confirmed receipt will be processed on the next recovery run.'),
        )
    return { result }
  },
})
