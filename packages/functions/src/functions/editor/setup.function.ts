import { z } from 'zod'
import { pikkuSessionlessFunc } from '#pikku/function'
import { readJobSearch } from '../../job-applier/onboarding.js'
import { setupState } from '../../lib/setup-state.js'

export const SetupInput = z.object({})
export const SetupState = z.object({
  folder: z.string(),
  resume: z.boolean(),
  letterProfile: z.boolean(),
  scoringProfile: z.boolean(),
  assistant: z.boolean(),
})

export const readSetup = pikkuSessionlessFunc({
  description: 'Say which files and programs a new install still needs, and where files go.',
  auth: false,
  readonly: true,
  input: SetupInput,
  output: SetupState,
  func: async ({ kysely }) => {
    const state = setupState()
    // A saved search gives the weights that a profile file would.
    return { ...state, scoringProfile: state.scoringProfile || !!(await readJobSearch(kysely)) }
  },
})
