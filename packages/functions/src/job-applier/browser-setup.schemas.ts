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
  retryPerson: z
    .boolean()
    .optional()
    .describe('The person says that their own browser is signed in and connected again.'),
})
export const BrowserSetup = z.object({
  /** Null until the person chose. The person’s own browser is used until then. */
  use: z.enum(['background', 'person']).nullable(),
  /** The installed browser that Job Applier runs a copy of. Null when there is none. */
  browser: z.string().nullable(),
  /** What the background browser last showed. Null until it was seen. */
  linkedin: z
    .enum(['signed_in', 'signed_out', 'check'])
    .nullable()
    .describe('`check`: LinkedIn asks for a code or a check, or limits the account.'),
  /** Epoch milliseconds. */
  checkedAt: z.number().nullable(),
  /** Since when the sign-in is over. Null while it is not. */
  expiredAt: z.number().nullable(),
  /** Since when Job Applier’s browser does not start. */
  startFailedAt: z.number().nullable(),
  /** Why work that fell back to the person’s own browser stopped there too. */
  personProblem: z.enum(['signed_out', 'not_connected']).nullable(),
  personAt: z.number().nullable(),
  /** The sign-in window is open. */
  signingIn: z.boolean(),
})
export const BrowseInput = z.object({
  name: z.string().max(40).describe('Which call to make. Leave out to list the calls.').optional(),
  input: z.record(z.string(), Json).optional().describe('The input of that call.'),
})
export const BrowseOutput = z.object({ answer: Json })
