import { z } from 'zod'
import { assistantApps } from '../providers/adapters/apps.js'
import { BrowserSetup } from './browser-setup.schemas.js'
import { ReadingState, ResumePreferences } from './resume-reading.schemas.js'
import { SearchSuggestion, Workplace } from './search-ideas.schemas.js'
import { SearchPriorities } from './search-priorities.schemas.js'
import { SearchedRole, searchLimits, targetLimits } from './search-targets.schemas.js'

const term = z.string().max(searchLimits.length)

/** What the person looks for. */
export const JobSearch = z.object({
  /** Every title of `targets`, most important kind of role first. */
  roles: z.array(term),
  /** The kinds of role that are searched for now, with their titles. One that is off is left out. */
  targets: z.array(SearchedRole),
  /** Most important first. */
  industries: z.array(term),
  locations: z.array(term),
  /** Empty means all of them. */
  workplaces: z.array(Workplace),
  /** Skills, industries or other words that count for a posting. They narrow no search. */
  keywords: z.array(term),
  /** Titles to leave out. */
  exclude: z.array(term),
  queries: z.array(z.string()),
})
export type JobSearch = z.infer<typeof JobSearch>

export const SaveJobSearchInput = z
  .object({
    roles: z
      .array(term)
      .min(1)
      .max(targetLimits.list * targetLimits.titles)
      .optional()
      .describe(
        'Job titles to search for, of any profession, such as "Registered Nurse". Leave them out to keep the ones that saveSearchTargets saved. With it the person groups them by kind of role and puts them in order.',
      ),
    locations: z
      .array(term)
      .max(searchLimits.locations)
      .optional()
      .describe(
        'Places to search, such as "Pennsylvania". Leave out only when the person said that anywhere is fine.',
      ),
    workplaces: z.array(Workplace).max(3).optional().describe('Leave out when any is fine.'),
    keywords: z
      .array(term)
      .max(searchLimits.keywords)
      .optional()
      .describe(
        'Skills, industries or other words the person wants in a job. They count for a posting and never narrow the searches.',
      ),
    exclude: z
      .array(term)
      .max(searchLimits.exclude)
      .optional()
      .describe('Titles to leave out, such as "Nurse Manager". Whole words are compared.'),
    queries: z
      .array(z.string().max(searchLimits.query))
      .max(searchLimits.queries)
      .optional()
      .describe(
        'Only searches the person worded themselves, word for word, or their own LinkedIn job search links. They are used instead of searches made from the roles.',
      ),
    savedAt: z
      .number()
      .optional()
      .describe(
        'The `savedAt` of the search this replaces. When it was changed meanwhile, nothing is saved.',
      ),
  })
  .describe(
    'The whole search. It replaces the saved one, except that `roles` and the industries stay when they are left out.',
  )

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
export const SuggestSearchInput = z.object({
  decline: z
    .boolean()
    .optional()
    .describe(
      'True only to record that the person said no to the ideas there are. Nothing is read anew.',
    ),
})
export const ChooseAssistantInput = z.object({
  assistant: z
    .enum(assistantApps.map(({ name }) => name))
    .describe('The one the person named. It must be installed on this Mac.'),
})
/** Every save during setup returns this, so nothing has to be read again. */
export const NextStep = z.object({
  complete: z.boolean(),
  /** The first step that is not done. */
  next: z.enum(['assistant', 'resume', 'search', 'browser', 'reading', 'finish', 'done']),
  /** For the main agent: what to say and do now. Null when nothing is left to do. */
  guide: z.string().nullable(),
})
export const Onboarding = NextStep.extend({
  /**
   * How the person's résumés are kept and what to ask, on the steps that need it. Otherwise null:
   * listResumes gives it too.
   */
  resumes: z.string().nullable(),
  /** The assistant that Job Applier uses. */
  assistant: z.string().nullable(),
  resume: MainResume.extend({
    /** As listResumes names it. Until it is there, this is the file's name. */
    name: z.string(),
    /** The name of the file it was saved from. */
    file: z.string(),
    reading: ReadingState,
    ...ResumePreferences.shape,
  }).nullable(),
  search: JobSearchView.nullable(),
  /**
   * What the main résumé suggests to search for. Only the person makes it the job search. After
   * their answer the state is `settled`, and the ideas stay readable.
   */
  suggested: SearchSuggestion,
  /** Whether the person ranked what matters most in a job or skipped it. Setup needs neither. */
  priorities: z.object({ saved: z.boolean(), skipped: z.boolean() }).nullable(),
  /** Which browser does the browser work, and whether Job Applier's own is signed in. */
  browser: BrowserSetup.omit({ signingIn: true }),
})

export const SearchPrioritiesSaved = SearchPriorities.extend(NextStep.shape)
export const BrowserSetupStep = BrowserSetup.extend(NextStep.shape)

export const ResumeCandidates = z.object({
  /** Newest first. */
  files: z.array(z.object({ path: z.string(), name: z.string(), modifiedAt: z.string() })),
  /** Folders that this Mac did not let the app look in. */
  unreadable: z.array(z.string()),
  /** The same in words for the person, or null. The files that were found are still listed. */
  note: z.string().nullable(),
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
