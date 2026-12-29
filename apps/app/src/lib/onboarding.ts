import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { I18nString } from '@pikku/react'
import { m } from '@/i18n/messages'
import { desktop } from './desktop'
import { byWeight } from './priorities'
import {
  factors,
  type Factor,
  type Weights,
} from '../../../../packages/functions/src/job-applier/search-priorities.schemas'

export const readOnboarding = () => desktop.post('/onboarding/read', {})
export type Onboarding = Awaited<ReturnType<typeof readOnboarding>>

export const workplaces = {
  onsite: () => m.setup__onsite(),
  hybrid: () => m.setup__hybrid(),
  remote: () => m.setup__remote(),
}
export type Workplace = keyof typeof workplaces
export const everyWorkplace = Object.keys(workplaces) as Workplace[]

/** The one paper size that made résumés use, or null while they are in both or set up by hand. */
export const onlyPaper = (resume: Onboarding['resume'] | undefined) =>
  !resume || resume.reading === 'none'
    ? null
    : resume.paper === 'letter'
      ? ('us' as const)
      : resume.paper === 'a4'
        ? ('eu' as const)
        : null

export const onboardingKey = ['onboarding']
export const targetsKey = ['search-targets']
/** The roles and industries the person looks for, each list in its order of priority. */
export const useSearchTargets = () =>
  useQuery({ queryKey: targetsKey, queryFn: () => desktop.post('/search/targets/read', {}) })
export const factorNames: Record<Factor, () => I18nString> = {
  location: () => m.targets__factorLocation(),
  role: () => m.targets__factorRole(),
  experienceFit: () => m.targets__factorExperience(),
  salary: () => m.targets__factorSalary(),
  industry: () => m.targets__factorIndustry(),
}
export const rankingKey = ['search-priorities']
export const readRanking = () => desktop.post('/search/priorities/read', {})
/** How much each factor of a job counts for the person. */
export const useRanking = () =>
  useQuery({
    queryKey: rankingKey,
    queryFn: readRanking,
    // The person can rank them in the main chat, too.
    refetchInterval: 5000,
  })
/** Each factor that counts with its number, the largest first. */
export const rankedFactors = (weights: Weights) =>
  byWeight(factors, weights)
    .filter((factor) => weights[factor])
    .map((factor) =>
      m.settings__rankingFactor({ name: factorNames[factor](), percent: weights[factor] }),
    )
/** The person's setup. Their assistant can do the same steps, so it is read again until done. */
export const useOnboarding = () =>
  useQuery({
    queryKey: onboardingKey,
    queryFn: readOnboarding,
    refetchInterval: ({ state }) =>
      state.data?.complete === false ||
      state.data?.resume?.reading === 'reading' ||
      state.data?.suggested.state === 'reading'
        ? 5000
        : false,
  })

/** The résumés for each role and industry, made or only suggested. */
export const useResumeBranches = () =>
  useQuery({
    queryKey: ['resume-branches'],
    queryFn: () => desktop.post('/resume/branches/read', {}),
  })

/** Reads again what follows from the setup. */
export function useFollowSetup() {
  const client = useQueryClient()
  return () => {
    // Estimates follow the role types, and the first-run list follows what is saved.
    for (const key of [['tracker'], targetsKey, ['setup'], ['resume-reading'], ['comparison']])
      void client.invalidateQueries({ queryKey: key })
    void client.invalidateQueries({ queryKey: ['outline'] })
  }
}

function useSave<Input>(mutationFn: (input: Input) => Promise<Onboarding>) {
  const client = useQueryClient()
  const follow = useFollowSetup()
  return useMutation({
    mutationFn,
    onMutate: () => client.cancelQueries({ queryKey: onboardingKey }),
    onSuccess: (data) => {
      client.setQueryData<Onboarding>(onboardingKey, data)
      follow()
    },
  })
}

const types = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  md: 'text/markdown',
  txt: 'text/plain',
} as const
export const resumeFiles = Object.keys(types)
  .map((extension) => '.' + extension)
  .join(',')

/** Browsers can leave a file's type empty, so the name decides. */
async function saveResume(file: File) {
  const { name } = file
  const contentType = types[name.split('.').pop()?.toLowerCase() as keyof typeof types] ?? types.txt
  const upload = await desktop.post('/onboarding/resume/upload', { name, contentType })
  const { fileKey } = await desktop.uploadFile(upload, file, contentType)
  return desktop.post('/onboarding/resume/save', { upload: { fileKey, name } })
}

export const useSaveResume = () => useSave(saveResume)
type Preferences = Parameters<typeof desktop.post<'/onboarding/resume/preferences'>>[1]
export const useSavePreferences = () =>
  useSave((input: Preferences) => desktop.post('/onboarding/resume/preferences', input))
export const useSuggestSearch = () =>
  useSave<void>(() => desktop.post('/onboarding/search/suggest', {}))
export const useFinish = () => useSave<void>(() => desktop.post('/onboarding/finish', {}))
