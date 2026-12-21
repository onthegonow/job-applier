import { z } from 'zod'
import { pikkuSessionlessFunc } from '#pikku/function'
import { checkUpdates } from '../../job-applier/updates.js'

export const UpdateCheckInput = z.object({})
export const UpdateCheckOutput = z.object({
  installed: z.string(),
  latest: z.string().nullable(),
  available: z.boolean(),
})

export const getAppUpdates = pikkuSessionlessFunc({
  description: 'Check the latest stable Job Applier release using local GitHub CLI access.',
  auth: false,
  readonly: true,
  input: UpdateCheckInput,
  output: UpdateCheckOutput,
  func: async () => checkUpdates(),
})
