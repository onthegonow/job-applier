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
import { pikkuSessionlessFunc } from '#pikku/function'
import { branches, comparison, enterpriseAvailable, resume } from '../../job-applier/drafts.js'

export const getComparison = pikkuSessionlessFunc({
  description: 'Load the saved comparison layout.',
  auth: false,
  readonly: true,
  input: ComparisonInput,
  output: ComparisonData,
  func: async (_, { jobId }) => ({
    ...comparison(undefined, undefined, jobId),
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
  func: async (_, { region, jobId }) => resume(region, undefined, undefined, jobId),
})
export const saveResume = pikkuSessionlessFunc({
  description: 'Compare prior field values before saving edits and preserving history.',
  auth: false,
  input: SaveResumeInput,
  output: ResumeData,
  func: async (
    { catalogSheets, kysely },
    { region, changes, jobId, decision, decisions, expectedVersion },
  ) => {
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
    if (!saved.conflicts.length) await catalogSheets.requestSync()
    return saved
  },
})
