import { join } from 'node:path'
import { ServiceUnavailableError } from '#pikku/error'
import { pikkuVoidFunc } from '#pikku/function'
import { readingWork as transcriptWork, scoringWork } from '../../interviews/interview-view.js'
import { fillWork } from '../../job-applier/answer-fill.js'
import { generatedAgain } from '../../job-applier/document-proposals.js'
import { reviewWork } from '../../job-applier/application-review.js'
import { scoringWork as jobsWork } from '../../job-applier/job-scores.js'
import { runPath } from '../../job-applier/outline.js'
import { readingWork as resumeWork } from '../../job-applier/resume-reading.js'
import { ideasWork } from '../../job-applier/search-ideas.js'
import { jobApplierPaths, lockedApplication, readJson } from '../../job-applier/storage.js'
import { linesWork } from '../../learning/approved-lines.js'
import { comparisonWork } from '../../learning/similar-requirements.js'
import { checksWork } from '../../job-search/listing-check.js'
import { rulesWork } from '../../learning/suggest-rules.js'
import { showRun } from '../editor/outline.function.js'
import { goesOnByItself, needsStart } from '../../lib/lost-runs.js'
import { nextRun } from '../../lib/start-once.js'
import { extractionWork } from '../../requirements/extraction-run.js'

type Work = Parameters<typeof nextRun>[1]
type Options = NonNullable<Awaited<ReturnType<typeof nextRun>>['start']>

// Pikku runs a step again after a restart, as often as its `retries` say. A run that used them all
// up has failed for Pikku, while nothing was wrong with its work. Only work that changes nothing
// outside is here, as listed in `lost-runs.ts`. Each new run has the key of the old one, so a page
// finds it, and the very same input, which is how `lost-runs.ts` counts them.
export const goOnWithLostRuns = pikkuVoidFunc({
  description:
    'Start work inside the app again whose run ended only because the app restarted too often.',
  func: async ({ kysely, workflowService, workflowRunService, logger }, _data, { rpc }) => {
    if (!workflowService || !workflowRunService)
      throw new ServiceUnavailableError('Workflow storage unavailable.')
    const goOn = async (work: Work, start: (options: Options) => Promise<unknown>) => {
      const next = await nextRun({ kysely, workflowService }, work)
      if (next.start)
        try {
          await start(next.start)
        } catch (error) {
          if (!(await workflowService.getRun(next.runId))) throw error
        }
      return next.runId
    }
    const again = 'when-finished' as const
    for (const run of await workflowRunService.listRuns({ status: 'failed', limit: 50 }))
      try {
        const { input } = run
        if (run.workflow === 'generateReviewedDocument') {
          const file = runPath(input)
          // Also when the app died after the start and before the file was written.
          if (!(await goesOnByItself(kysely, run))) continue
          const lock = join(jobApplierPaths().local, 'document-starts', input.id)
          await lockedApplication(lock, async () => {
            // A later start by the person took its place.
            if (readJson<string | null>(file, null) !== run.id) return
            const work = { ...generatedAgain(run.id), again: 'never' as const }
            const runId = await goOn(work, (options) =>
              rpc.startWorkflow('generateReviewedDocument', input, options),
            )
            showRun(input, runId)
          })
          continue
        }
        if (!(await needsStart(kysely, run))) continue
        switch (run.workflow) {
          case 'checkListings':
            // Still the one run of the day it was for.
            await goOn({ ...checksWork(input.jobId, run.createdAt.getTime()), again }, (options) =>
              rpc.startWorkflow('checkListings', input, options),
            )
            break
          case 'prepareMainResume':
            await goOn({ ...resumeWork(input.revision), again }, (options) =>
              rpc.startWorkflow('prepareMainResume', input, options),
            )
            break
          case 'suggestSearch':
            await goOn({ ...ideasWork(input.fileKey), again }, (options) =>
              rpc.startWorkflow('suggestSearch', input, options),
            )
            break
          case 'extractRequirements':
            await goOn({ ...extractionWork(input.jobId, input.sourceHash), again }, (options) =>
              rpc.startWorkflow('extractRequirements', input, options),
            )
            break
          case 'compareRequirements':
            await goOn({ ...comparisonWork(input.jobId), again }, (options) =>
              rpc.startWorkflow('compareRequirements', input, options),
            )
            break
          case 'readInterviewTranscript':
            await goOn({ ...transcriptWork(input.interviewId, input.revision), again }, (options) =>
              rpc.startWorkflow('readInterviewTranscript', input, options),
            )
            break
          case 'scoreInterviewAnswers':
            await goOn({ ...scoringWork(input.interviewId, input.revision), again }, (options) =>
              rpc.startWorkflow('scoreInterviewAnswers', input, options),
            )
            break
          case 'fillSavedAnswers':
            await goOn({ ...fillWork(input.jobId), again }, (options) =>
              rpc.startWorkflow('fillSavedAnswers', input, options),
            )
            break
          case 'reviewApplication':
            await goOn({ ...reviewWork(input.jobId), again }, (options) =>
              rpc.startWorkflow('reviewApplication', input, options),
            )
            break
          case 'suggestRules':
            await goOn({ ...rulesWork(input), again }, (options) =>
              rpc.startWorkflow('suggestRules', input, options),
            )
            break
          case 'scoreJobs':
            await goOn({ ...jobsWork(input.batch), again }, (options) =>
              rpc.startWorkflow('scoreJobs', input, options),
            )
            break
          case 'keepApprovedLines':
            await goOn({ ...linesWork(input.jobId), again }, (options) =>
              rpc.startWorkflow('keepApprovedLines', input, options),
            )
            break
          // These look up by themselves what is still to be done.
          case 'writeOutreachDrafts':
            await rpc.invoke('draftOutreachSoon')
            break
          case 'sortApprovedMessages':
            await rpc.invoke('sortMessagesSoon')
            break
          case 'learnFromChoices':
          case 'readChoice':
            await rpc.invoke('learnFromChoicesSoon')
            break
          case 'readWhoHires':
            await rpc.invoke('readWhoHiresSoon')
            break
          case 'scoreChangedSearch':
            await rpc.invoke('scoreAfterChanges')
            break
        }
      } catch (error) {
        logger.warn(`Run ${run.id} is started again on the next schedule.`, error as Error)
      }
  },
})
