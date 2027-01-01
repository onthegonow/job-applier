import { z } from 'zod'
import { JobId } from '../applications/application-cli.schemas.js'

/** The pages of the app that the main thread can show. `places` in `services/open-pages.ts` says where each is. */
export const PageName = z.enum([
  'tracker',
  'boards',
  'stats',
  'emails',
  'clinics',
  'resume',
  'mainResumes',
  'letter',
  'form',
  'outreach',
  'interviews',
  'linkedinProfile',
  'rules',
  'settings',
])
export const OpenPageInput = z.object({
  page: PageName,
  jobId: JobId.optional().describe('Needed for resume, letter, form and outreach. Else leave out.'),
  focus: z
    .string()
    .max(420)
    .optional()
    .describe(
      'What to land on, often as readActionItems gives it: emails mail:<messageId>; clinics clinic:<domain>; resume change:<id>, or eu or us for that version; form field:<id>; outreach lead:<id>; interviews reply:<id> or prep:<jobId>; linkedinProfile study:<id>; rules rule:<id>; settings assistant, resume, roles, search, browser, ranking, branches, email or updates.',
    ),
})
/** Where a page of the app is: its route, and what stands behind it in the address. */
export const PagePlace = z.object({
  to: z.enum([
    '/app',
    '/app/resume',
    '/app/letters',
    '/app/forms',
    '/app/outreach',
    '/app/interviews',
    '/app/peers',
    '/app/rules',
    '/app/settings',
  ]),
  search: z.record(z.string(), z.string()),
})
/** What an open page is asked to show. */
export const PageRequest = PagePlace.extend({
  id: z.uuid(),
  page: PageName,
  /** The job's company and title, for the notice. */
  about: z.string().nullable(),
})
/** What keeps a page from leaving by itself: the person is in the middle of something there. */
export const PageBusy = z.enum(['unsaved', 'typing', 'dialog'])
export const PageShows = z.object({
  path: z.string().max(200),
  tab: z.string().max(40).nullable(),
  /** The job the page is about. Null when it is about none. */
  jobId: JobId.nullable(),
  heading: z.string().max(300).nullable(),
  /** Set when the page stayed where it was and shows a notice with a button instead. */
  busy: PageBusy.nullable(),
})
/** Without `shows` a page takes the request. With it, it says what came of it. */
export const AnswerOpenPageInput = z.object({ id: z.uuid(), shows: PageShows.optional() })
/** False for a request that another page took, or that is over. Then the page does nothing. */
export const AnswerOpenPageOutput = z.object({ yours: z.boolean() })
/** The app's own window, or a tab of a browser. */
export const PageHost = z.enum(['window', 'browser'])
export const FollowOpenPageInput = z.object({ host: PageHost })
export const OpenPageOutput = z.object({
  /**
   * `open`: the page shows what was asked. `offered`: the person is busy there, and has a notice
   * with a button. `other`: it shows something else. `unanswered`: a page took the request and then
   * said nothing. `none`: no page answered.
   */
  state: z.enum(['open', 'offered', 'other', 'unanswered', 'none']),
  message: z.string(),
  host: PageHost.nullable(),
  busy: PageBusy.nullable(),
  /** What the page shows now, as it said itself. */
  shows: z
    .object({
      page: PageName.nullable(),
      jobId: JobId.nullable(),
      title: z.string().nullable(),
      company: z.string().nullable(),
      heading: z.string().nullable(),
    })
    .nullable(),
})
