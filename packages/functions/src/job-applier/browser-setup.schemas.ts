import { z } from 'zod'
import { Json } from '../lib/json.js'

export const BrowserSetupInput = z.object({
  use: z
    .enum(['background', 'person'])
    .optional()
    .describe(
      'Which browser does the browser work from now on: Job Applier’s own background browser, or the person’s.',
    ),
  signIn: z
    .boolean()
    .optional()
    .describe(
      'Open LinkedIn’s sign-in page in a window of the background browser, for the person.',
    ),
  check: z
    .boolean()
    .optional()
    .describe('Open LinkedIn once in the background to see whether it is still signed in.'),
})
export const BrowserSetup = z.object({
  /** Null until the person chose. The person’s own browser is used until then. */
  use: z.enum(['background', 'person']).nullable(),
  /** The installed browser that Job Applier runs a copy of. Null when there is none. */
  browser: z.string().nullable(),
  /** What the background browser last showed. Null until it was seen. */
  linkedin: z.enum(['signed_in', 'signed_out']).nullable(),
  /** Epoch milliseconds. */
  checkedAt: z.number().nullable(),
  /** The sign-in window is open. */
  signingIn: z.boolean(),
})
export const BrowseInput = z.object({
  name: z.string().max(40).describe('Which call to make. Leave out to list the calls.').optional(),
  input: z.record(z.string(), Json).optional().describe('The input of that call.'),
})
export const BrowseOutput = z.object({ answer: Json })
