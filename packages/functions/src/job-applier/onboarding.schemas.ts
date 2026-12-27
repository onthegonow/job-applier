import { z } from 'zod'
import { ReadingState, ResumePreferences } from './resume-reading.schemas.js'

export const Workplace = z.enum(['onsite', 'hybrid', 'remote'])
const term = z.string().max(100)

/** What the person looks for. */
export const JobSearch = z.object({
  roles: z.array(term),
  locations: z.array(term),
  /** Empty means all of them. */
  workplaces: z.array(Workplace),
  queries: z.array(z.string()),
})
export type JobSearch = z.infer<typeof JobSearch>

export const SaveJobSearchInput = z
  .object({
    roles: z
      .array(term)
      .min(1)
      .max(10)
      .describe('Role types as the person says them, such as "Chief of Staff".'),
    locations: z
      .array(term)
      .max(10)
      .optional()
      .describe(
        'Places to search, such as "Pennsylvania". Leave out only when `workplaces` is just remote.',
      ),
    workplaces: z.array(Workplace).max(3).optional().describe('Leave out when any is fine.'),
    queries: z
      .array(z.string().max(500))
      .max(20)
      .optional()
      .describe(
        'Only searches the person worded themselves, word for word, or their own LinkedIn job search links. They are used instead of searches made from the roles.',
      ),
  })
  .describe('The whole search. It replaces the saved one.')

export const LinkedInSearch = z.object({
  keywords: z.string(),
  /** Null for a search anywhere, or for a link the person gave. */
  location: z.string().nullable(),
  url: z.string(),
})
export const JobSearchView = JobSearch.extend({
  savedAt: z.number(),
  /** Every search to run on LinkedIn. The same keywords and location work on another board. */
  linkedin: z.array(LinkedInSearch),
  /** The names a review may use as its `market`. */
  markets: z.array(z.string()),
})
export type JobSearchView = z.infer<typeof JobSearchView>

export const MainResume = z.object({ name: z.string(), savedAt: z.number() })
export const OnboardingInput = z.object({})
export const Onboarding = z.object({
  complete: z.boolean(),
  /** The first step that is not done. */
  next: z.enum(['assistant', 'resume', 'search', 'finish', 'done']),
  /** For the main agent: what to say and do now. Null when nothing is left to do. */
  guide: z.string().nullable(),
  /** The assistant that Job Applier uses. */
  assistant: z.string().nullable(),
  resume: MainResume.extend({ reading: ReadingState, ...ResumePreferences.shape }).nullable(),
  search: JobSearchView.nullable(),
})

export const ResumeCandidates = z.object({
  /** Newest first. */
  files: z.array(z.object({ path: z.string(), name: z.string(), modifiedAt: z.string() })),
  /** Folders that this Mac did not let the app look in. */
  unreadable: z.array(z.string()),
})

const fileName = z.string().min(1).max(255)
export const SaveMainResumeInput = z
  .object({
    path: z.string().max(1024).optional().describe('A PDF, Word (.docx), .md or .txt file.'),
    text: z.string().max(200_000).optional().describe('Pasted résumé text.'),
    upload: z
      .object({ fileKey: z.string().max(200), name: fileName })
      .optional()
      .describe('For the app’s own window.'),
  })
  .describe('Give exactly one of these.')
export const ResumeUploadInput = z.object({ name: fileName, contentType: z.string().max(100) })
export const ResumeUpload = z.object({
  uploadUrl: z.string(),
  uploadMethod: z.enum(['PUT', 'POST']).optional(),
  uploadHeaders: z.record(z.string(), z.string()).optional(),
  fileKey: z.string(),
})
export const MainResumeLink = MainResume.extend({
  /** Opens the stored copy for five minutes. */
  url: z.string(),
})
