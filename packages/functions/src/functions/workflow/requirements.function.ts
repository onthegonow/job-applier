import { ConflictError } from '#pikku/error'
import { editApplication } from '../../job-applier/submission.js'
import { pikkuSessionlessFunc } from '#pikku/function'
import { readJobSearch } from '../../job-applier/onboarding.js'
import { readTracker } from '../../job-applier/tracker.js'
import {
  analyzeJobRequirements,
  editorRequirements,
  rankRequirements,
} from '../../job-applier/requirements.js'
import {
  RankRequirements,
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
  func: async ({ catalogSheets, kysely, requirementsModel }, { jobId, source }) => {
    if (
      source === 'tracker' &&
      !(await readTracker(kysely, catalogSheets)).jobs.some(
        (j) => j.id === jobId && !j.hiddenFromTracker && !j.applied && j.selected && j.downloaded,
      )
    )
      throw new ConflictError('Select a downloaded job in Tracker before starting.')
    const search = await readJobSearch(kysely)
    const result = await editApplication(kysely, jobId, () =>
      analyzeJobRequirements(catalogSheets, jobId, requirementsModel, undefined, {
        selection: 'manual',
        search,
      }),
    )
    return result
  },
})

export const getJobRequirements = pikkuSessionlessFunc({
  description: 'Read the selected posting’s exact requirement evidence from the local catalog.',
  input: AnalyzeJobInput,
  output: JobRequirements,
  func: async ({ catalogSheets, kysely }, { jobId }) =>
    editorRequirements(catalogSheets, jobId, undefined, await readJobSearch(kysely)),
})

export const listSelectedApplications = pikkuSessionlessFunc({
  description: 'List jobs explicitly selected in the local tracker.',
  input: SelectedJobsInput,
  output: SelectedJobsOutput,
  func: async ({ kysely, catalogSheets }) => ({
    jobs: (await readTracker(kysely, catalogSheets)).jobs
      .filter((j) => !j.hiddenFromTracker && !j.applied && j.selected && j.downloaded)
      .map(({ id, company, title }) => ({ id, company, title })),
  }),
})

export const setRequirementPriority = pikkuSessionlessFunc({
  description: 'Save a complete per-posting qualification order against the displayed revision.',
  auth: false,
  input: RankRequirements,
  output: JobRequirements,
  func: async ({ catalogSheets, kysely }, input) => {
    const search = await readJobSearch(kysely)
    return editApplication(kysely, input.jobId, () =>
      rankRequirements(catalogSheets, input, undefined, search),
    )
  },
})
