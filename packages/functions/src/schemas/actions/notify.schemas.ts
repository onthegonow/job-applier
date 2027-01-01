import { z } from 'zod'

export const MenuStateInput = z.object({})
export const MenuState = z.object({
  /** Workflow steps and schedules running now. */
  working: z.number().int(),
  /** Tasks that wait for the assistant or are with it. */
  waiting: z.number().int(),
  /** The person paused all work. */
  paused: z.boolean(),
})
export const ClaimNoticesInput = z.object({
  /** Keys from the Needs-you list. */
  keys: z.array(z.string().max(200)).max(500),
  /** False when the app stayed quiet because its window was in front. */
  shown: z.boolean(),
})
export const ClaimedNotices = z.object({
  keys: z.array(z.string()),
  /** The notification for the new ones, in the words the main chat uses too. Null shows nothing. */
  text: z.string().nullable(),
})
