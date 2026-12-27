import { pikkuSessionlessFunc } from '#pikku/function'
import {
  finishOnboarding as finish,
  findResumes as find,
  mainResumeLink,
  readOnboarding as read,
  resumeUpload,
  saveJobSearch as saveSearch,
  saveMainResume as saveResume,
  usualFolders,
} from '../../job-applier/onboarding.js'
import {
  MainResumeLink,
  Onboarding,
  OnboardingInput,
  ResumeCandidates,
  ResumeUpload,
  ResumeUploadInput,
  SaveJobSearchInput,
  SaveMainResumeInput,
} from '../../job-applier/onboarding.schemas.js'

export const readOnboarding = pikkuSessionlessFunc({
  mcp: true,
  description:
    'Read this first in a conversation. It gives the person’s setup: the assistant, their main résumé and their job search with its LinkedIn searches. While `complete` is false, do what `guide` says. Afterwards use this résumé and search, and never assume a profession or a place.',
  auth: false,
  readonly: true,
  input: OnboardingInput,
  output: Onboarding,
  func: async ({ kysely }) => read(kysely),
})

export const findResumes = pikkuSessionlessFunc({
  mcp: true,
  description:
    'List likely résumé files in the person’s Documents, Desktop and Downloads folders, newest first. No file is opened. Ask which one is current before saving it.',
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
    'Store a copy of the résumé the person confirmed as their main one, from its path or pasted text. It replaces the copy before it and never changes their file.',
  auth: false,
  input: SaveMainResumeInput,
  output: Onboarding,
  func: async ({ kysely, content }, input) => {
    await saveResume({ kysely, content }, input)
    return read(kysely)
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
    'Save the role types, locations and workplaces the person confirmed. The whole search is replaced, and the LinkedIn searches come from it.',
  auth: false,
  input: SaveJobSearchInput,
  output: Onboarding,
  func: async ({ kysely }, input) => {
    await saveSearch(kysely, input)
    return read(kysely)
  },
})

export const finishOnboarding = pikkuSessionlessFunc({
  mcp: true,
  description:
    'Mark setup as complete, after the person confirmed the saved résumé and job search.',
  auth: false,
  input: OnboardingInput,
  output: Onboarding,
  func: async ({ kysely }) => {
    await finish(kysely)
    return read(kysely)
  },
})
