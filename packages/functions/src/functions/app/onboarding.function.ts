import { ConflictError } from '#pikku/error'
import { pikkuSessionlessFunc } from '#pikku/function'
import { firstSteps } from '../../job-applier/action-items.js'
import { finishedGuide } from '../../job-applier/onboarding-guide.js'
import { jobApplierPaths } from '../../job-applier/storage.js'
import { readTracker } from '../../job-applier/tracker.js'
import {
  finishOnboarding as finish,
  findResumes as find,
  mainResumeLink,
  readJobSearch,
  readOnboarding as readSetup,
  resumeUpload,
  saveJobSearch as saveSearch,
  saveMainResume as saveResume,
  usualFolders,
} from '../../job-applier/onboarding.js'
import {
  ChooseAssistantInput,
  MainResumeLink,
  Onboarding,
  OnboardingInput,
  ResumeCandidates,
  ResumeUpload,
  ResumeUploadInput,
  SaveJobSearchInput,
  SaveMainResumeInput,
  SuggestSearchInput,
} from '../../job-applier/onboarding.schemas.js'
import {
  saveResumePreferences as savePreferences,
  type mainResumeReading,
} from '../../job-applier/resume-reading.js'
import { ResumePreferencesInput } from '../../job-applier/resume-reading.schemas.js'
import {
  declineIdeas,
  ideasWork,
  mainResumeKey,
  searchSuggestion,
} from '../../job-applier/search-ideas.js'
import { nextRun } from '../../lib/start-once.js'
import { assistantApps } from '../../providers/adapters/apps.js'
import { appName } from '../../providers/adapters/plugin-files.js'

const read = ({ kysely, workflowService }: Parameters<typeof mainResumeReading>[0]) =>
  readSetup(kysely, jobApplierPaths(), workflowService)

export const readOnboarding = pikkuSessionlessFunc({
  mcp: true,
  description:
    'Read this first in a conversation. It gives the person’s setup: the assistant, their main résumé and their job search with its LinkedIn searches. While `guide` is not null, do what it says. `resumes` says how their résumés are kept as a tree of forks, on the steps that need it. listResumes gives it at any time. Afterwards use this résumé and search, and never assume a profession or a place. `suggested` holds ideas from the résumé that the person has not confirmed: never search for them. Once its `state` is `settled` they have answered them, so mention them only if the person asks.',
  auth: false,
  readonly: true,
  input: OnboardingInput,
  output: Onboarding,
  func: async ({ kysely, workflowService }) => read({ kysely, workflowService }),
})

export const chooseAssistant = pikkuSessionlessFunc({
  mcp: true,
  description:
    'Save which assistant does Job Applier’s own work, as its button in Settings does. Ask the person first, and suggest the one this conversation runs in. It can be changed at any time.',
  auth: false,
  input: ChooseAssistantInput,
  output: Onboarding,
  func: async ({ kysely, workflowService }, { assistant }, { rpc }) => {
    const { id } = assistantApps.find(({ name }) => name === assistant)!
    await rpc.invoke('setUpAssistant', { choose: id })
    return read({ kysely, workflowService })
  },
})

export const findResumes = pikkuSessionlessFunc({
  mcp: true,
  description:
    'List likely résumé files in the person’s Documents, Desktop and Downloads folders, newest first. Ask whether they want this search before you call it: a path or text they give needs none. No file is opened. `note` names folders macOS keeps closed: pass it on, and use the files that are listed. Ask which one is current before saving it.',
  auth: false,
  readonly: true,
  input: OnboardingInput,
  output: ResumeCandidates,
  func: async () => find(usualFolders()),
})

export const requestResumeUpload = pikkuSessionlessFunc({
  description: 'Sign a short-lived upload for one résumé file.',
  auth: false,
  input: ResumeUploadInput,
  output: ResumeUpload,
  func: async ({ content }, { name, contentType }) => resumeUpload(content, name, contentType),
})

export const saveMainResume = pikkuSessionlessFunc({
  mcp: true,
  description:
    'Store a copy of the résumé the person confirmed as their main one, from its path or pasted text. It replaces the copy before it, so use it for the first main résumé or a newer version of it. For one more main, or a version for a kind of role or a job, use forkResume. It never changes their file. Job Applier then reads it into its editable form, which the person checks. Until a job search is saved, it also reads what the résumé suggests to search for.',
  auth: false,
  input: SaveMainResumeInput,
  output: Onboarding,
  func: async ({ kysely, content, workflowService }, input, { rpc }) => {
    await saveResume({ kysely, content }, input)
    await rpc.invoke('startMainResumeReading', {})
    if (await readJobSearch(kysely)) return read({ kysely, workflowService })
    return rpc.invoke('suggestJobSearch', {})
  },
})

export const suggestJobSearch = pikkuSessionlessFunc({
  mcp: true,
  description:
    'Read the main résumé for ideas of what to search for: kinds of role with their titles by level, industries, locations, workplaces, keywords and titles to leave out, each with its reason. It starts by itself with the first résumé, so call it only to try again or when the person asks for new ideas later. Read readOnboarding until `suggested.state` is no longer `reading`. The saved job search stays as it is until the person confirms a new one and you call saveSearchTargets or saveJobSearch. When they say no to the ideas, call it with `decline: true`: it reads nothing, and the ideas are not offered again.',
  tags: ['outbound'],
  auth: false,
  input: SuggestSearchInput,
  output: Onboarding,
  func: async ({ kysely, workflowService }, { decline }, { rpc }) => {
    const fileKey = await mainResumeKey(kysely)
    if (!fileKey) throw new ConflictError('Save the main résumé first.')
    if (decline) {
      if ((await searchSuggestion({ kysely, workflowService })).state === 'reading')
        throw new ConflictError(
          'The ideas are still being read. Ask the person once they are here.',
        )
      await declineIdeas(kysely, fileKey)
      return read({ kysely, workflowService })
    }
    if (workflowService) {
      const work = { ...ideasWork(fileKey), again: 'when-finished' as const }
      const next = await nextRun({ kysely, workflowService }, work)
      if (next.start)
        try {
          await rpc.startWorkflow('suggestSearch', { fileKey }, next.start)
        } catch (error) {
          if (!(await workflowService.getRun(next.runId))) throw error
        }
    }
    return read({ kysely, workflowService })
  },
})

export const readMainResume = pikkuSessionlessFunc({
  mcp: true,
  description: 'Get a link to the stored main résumé that works for five minutes.',
  auth: false,
  readonly: true,
  input: OnboardingInput,
  output: MainResumeLink,
  func: async ({ kysely, content }) => mainResumeLink({ kysely, content }),
})

export const saveJobSearch = pikkuSessionlessFunc({
  mcp: true,
  description:
    'Save the job search the person confirmed: locations, workplaces, keywords and titles to leave out. Roles and industries belong to saveSearchTargets: save them there first, and leave `roles` out here, which keeps the saved roles and industries as they are. Use it for the ideas from their résumé, for a job they described in their own words, and for any later change. Everything else is replaced, so repeat what stays. The LinkedIn searches come from it.',
  auth: false,
  input: SaveJobSearchInput,
  output: Onboarding,
  func: async ({ kysely, workflowService }, input, { rpc }) => {
    await saveSearch(kysely, input)
    await rpc.invoke('scoreAfterChanges')
    return read({ kysely, workflowService })
  },
})

export const saveResumePreferences = pikkuSessionlessFunc({
  mcp: true,
  description:
    'Save the paper size the person chose for their résumés (letter, a4 or both), and a length only if they stated one. Only the chosen sizes are made. The length guides tailoring and is never enforced. Either can be changed at any time.',
  auth: false,
  input: ResumePreferencesInput,
  output: Onboarding,
  func: async ({ kysely, workflowService }, input) => {
    await savePreferences(kysely, input)
    return read({ kysely, workflowService })
  },
})

export const finishOnboarding = pikkuSessionlessFunc({
  mcp: true,
  description:
    'Mark setup as complete, after the person confirmed the saved résumé and job search. Its `guide` says what to offer next.',
  auth: false,
  input: OnboardingInput,
  output: Onboarding,
  func: async ({ kysely, catalogSheets, workflowService }) => {
    await finish(kysely, workflowService)
    const { jobs } = await readTracker(kysely, catalogSheets, jobApplierPaths())
    const steps = await firstSteps(kysely, jobs.length)
    return {
      ...(await read({ kysely, workflowService })),
      guide: finishedGuide(appName(jobApplierPaths().root), steps),
    }
  },
})
