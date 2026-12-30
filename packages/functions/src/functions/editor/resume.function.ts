import { editApplication } from '../../job-applier/submission.js'
import { jobApplierPaths } from '../../job-applier/storage.js'
import {
  ComparisonInput,
  ComparisonData,
  SaveComparisonInput,
  ResumeView,
  ResumeData,
  GetResumeInput,
  SaveResumeInput,
} from '../../job-applier/resume.schemas.js'
import { keepReviewed } from '../../job-applier/document-proposals.js'
import { unlessItFails } from '../../learning/learning-store.js'
import { pikkuSessionlessFunc } from '#pikku/function'
import { editableForks, openFork } from '../../job-applier/resume-tree.js'
import { readRequirementsSoon } from '../../requirements/taken-up.js'
import {
  branches,
  comparison,
  enterpriseAvailable,
  hasCopy,
  resume,
} from '../../job-applier/drafts.js'

export const getComparison = pikkuSessionlessFunc({
  description: 'Load the saved comparison layout.',
  auth: false,
  readonly: true,
  input: ComparisonInput,
  output: ComparisonData,
  func: async ({ kysely }, { jobId }) => ({
    ...comparison(undefined, undefined, jobId),
    forks: jobId ? [] : await editableForks(kysely),
    enterprise: enterpriseAvailable(jobApplierPaths().root, jobId),
    branches: branches(jobApplierPaths().root, jobId),
  }),
})
export const saveComparison = pikkuSessionlessFunc({
  description: 'Remember a pair of different résumé versions.',
  auth: false,
  input: SaveComparisonInput,
  output: ResumeView,
  func: async (_, { view, jobId }) => comparison(view, undefined, jobId),
})
export const getResume = pikkuSessionlessFunc({
  description: 'Load editable fields and the regional print template.',
  auth: false,
  readonly: true,
  input: GetResumeInput,
  output: ResumeData,
  func: async ({ kysely, content }, { region, jobId, fork }) =>
    fork ? openFork({ kysely, content }, fork) : resume(region, undefined, undefined, jobId),
})
export const saveResume = pikkuSessionlessFunc({
  description: 'Compare prior field values before saving edits and preserving history.',
  auth: false,
  input: SaveResumeInput,
  output: ResumeData,
  func: async (
    {
      catalogSheets,
      kysely,
      content,
      schedulerService,
      logger,
      workflowService,
      workflowRunService,
    },
    { region, changes, jobId, fork, decision, decisions, expectedVersion },
    { rpc },
  ) => {
    // The record of edits knows only the main résumés and the jobs, so a fork leaves none there.
    if (fork) return openFork({ kysely, content }, fork, { changes, expectedVersion })
    const first =
      !!jobId && region !== 'eu-enterprise' && !hasCopy(jobApplierPaths().root, region, jobId)
    const saved = await editApplication(kysely, jobId, () =>
      resume(
        region,
        changes,
        undefined,
        jobId,
        decision?.version ?? expectedVersion,
        undefined,
        decision,
        decisions,
      ),
    )
    if (!saved.conflicts.length) {
      const edit = {
        jobId,
        region,
        atMs: Date.now(),
        changes,
        decisions: decision ? [decision] : (decisions ?? []),
      }
      await unlessItFails(logger, async () => {
        // The timer returns at once, so the person never waits for the record. A host without one
        // records here. Pikku registers the function because of this direct call.
        if (schedulerService) await schedulerService.scheduleRPC(1, 'recordResumeEdit', edit)
        else await rpc.invoke('recordResumeEdit', edit)
      })
      const accepted = decisions?.find(({ action, reopen }) => action === 'accept' && !reopen)
      if (accepted && jobId && region !== 'eu-enterprise') {
        const from = { jobId, region, runId: accepted.run }
        // Before the answer, so the page finds it when it looks again.
        await unlessItFails(logger, () =>
          editApplication(kysely, jobId, () =>
            keepReviewed({ kysely, workflowService, workflowRunService }, from),
          ),
        )
      }
      await catalogSheets.requestSync()
      if (first) await readRequirementsSoon({ schedulerService, logger }, jobId)
    }
    return saved
  },
})
