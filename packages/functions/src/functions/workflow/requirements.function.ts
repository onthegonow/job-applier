import { pikkuSessionlessFunc } from '#pikku/function'
import { requireGoogleSheets, listSelectedTrackerJobs } from '../../job-applier/google-sheets.js'
import { analyzeJobRequirements, getReviewedRequirements } from '../../job-applier/requirements.js'
import {
  AnalyzeJobInput,
  JobRequirements,
  RequirementCheckpoint,
  SelectedJobsInput,
  SelectedJobsOutput,
} from '../../job-applier/requirement.schemas.js'

export const reviewJobRequirements = pikkuSessionlessFunc({
  description: 'Read the selected posting and update its requirement evidence in Google Sheets.',
  input: AnalyzeJobInput,
  output: RequirementCheckpoint,
  func: async ({ googleSheets, requirementsModel }, { jobId }) => {
    if (!googleSheets) return { status: 'needs-configuration' as const, count: 0 }
    return analyzeJobRequirements(googleSheets, jobId, requirementsModel)
  },
})

export const getJobRequirements = pikkuSessionlessFunc({
  description: 'Read the selected posting’s exact requirement evidence from Google Sheets.',
  input: AnalyzeJobInput,
  output: JobRequirements,
  func: async ({ googleSheets }, { jobId }) =>
    getReviewedRequirements(requireGoogleSheets(googleSheets), jobId),
})

export const listSelectedApplications = pikkuSessionlessFunc({
  description: 'List jobs explicitly selected in the live Google Sheets tracker.',
  input: SelectedJobsInput,
  output: SelectedJobsOutput,
  func: async ({ googleSheets }) => ({
    jobs: await listSelectedTrackerJobs(requireGoogleSheets(googleSheets)),
  }),
})
