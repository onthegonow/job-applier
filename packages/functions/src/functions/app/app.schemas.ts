import { z } from 'zod'
import { versionPattern } from '../../../../../release/version.ts'

const version = z.string().regex(versionPattern)

export const NoInput = z.object({})
export const PauseOutput = z.object({ person: z.boolean(), update: z.boolean() })
export const SetPauseInput = z.object({ paused: z.boolean() })

export const UpdateStatusOutput = z.object({
  installed: z.string(),
  latest: z.string().nullable(),
  notes: z.string().nullable(),
  available: z.boolean(),
  checkedMs: z.number().nullable(),
})
export const FoundUpdateInput = z.object({
  latest: version.nullable(),
  notes: z.string().max(5000).nullable(),
})
export const PrepareUpdateOutput = z.object({
  /** False when nothing holds new work back, so the count below proves nothing. */
  held: z.boolean(),
  /** Workflow steps and schedules still running. */
  working: z.number().int(),
})
export const ReleasedOutput = z.object({ installed: z.string() })
