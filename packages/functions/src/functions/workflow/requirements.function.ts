import { pikkuSessionlessFunc } from '#pikku/function'
import { requireGoogleSheets, listSelectedTrackerJobs } from '../../job-applier/google-sheets.js'
import { analyzeJobRequirements, getReviewedRequirements } from '../../job-applier/requirements.js'
import {
  AnalyzeJobInput,
  ReviewJobRequirementInput,
  JobRequirements,
  RequirementCheckpoint,
  SelectedJobsInput,
  SelectedJobsOutput,
} from '../../job-applier/requirement.schemas.js'

export const reviewJobRequirements = pikkuSessionlessFunc({
  description:
    'Read the selected posting and update its requirement evidence in the local catalog.',
  input: ReviewJobRequirementInput,
  output: RequirementCheckpoint,
  func: async ({ catalogSheets, googleSheets, requirementsModel }, { jobId, source }) => {
    if (source === 'tracker' && !googleSheets)
      throw new Error('Verify the selected tracker row through Codex before starting locally.')
    const result = await analyzeJobRequirements(
      catalogSheets,
      jobId,
      requirementsModel,
      undefined,
      { selection: source === 'tracker' ? googleSheets : 'manual' },
    )
    return result
  },
})

export const getJobRequirements = pikkuSessionlessFunc({
  description: 'Read the selected posting’s exact requirement evidence from the local catalog.',
  input: AnalyzeJobInput,
  output: JobRequirements,
  func: async ({ catalogSheets }, { jobId }) => getReviewedRequirements(catalogSheets, jobId),
})

export const listSelectedApplications = pikkuSessionlessFunc({
  description: 'List jobs explicitly selected in the live Google Sheets tracker.',
  input: SelectedJobsInput,
  output: SelectedJobsOutput,
  func: async ({ googleSheets }) => ({
    jobs: await listSelectedTrackerJobs(requireGoogleSheets(googleSheets)),
  }),
})
