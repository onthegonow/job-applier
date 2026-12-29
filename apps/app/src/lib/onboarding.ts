import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { m } from '@/i18n/messages'
import { desktop } from './desktop'

const read = () => desktop.post('/onboarding/read', {})
export type Onboarding = Awaited<ReturnType<typeof read>>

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
/** The person's setup. Their assistant can do the same steps, so it is read again until done. */
export const useOnboarding = () =>
  useQuery({
    queryKey: onboardingKey,
    queryFn: read,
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

function useSave<Input>(mutationFn: (input: Input) => Promise<Onboarding>) {
  const client = useQueryClient()
  return useMutation({
    mutationFn,
    onMutate: () => client.cancelQueries({ queryKey: onboardingKey }),
    onSuccess: (data) => {
      client.setQueryData<Onboarding>(onboardingKey, data)
      // Estimates follow the role types, and the first-run list follows what is saved.
      void client.invalidateQueries({ queryKey: ['tracker'] })
      void client.invalidateQueries({ queryKey: targetsKey })
      void client.invalidateQueries({ queryKey: ['setup'] })
      void client.invalidateQueries({ queryKey: ['resume-reading'] })
      void client.invalidateQueries({ queryKey: ['comparison'] })
      void client.invalidateQueries({ queryKey: ['outline'] })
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
type SaveSearch = Parameters<typeof desktop.post<'/onboarding/search/save'>>[1]
/** Everything but the roles. They have a list of their own, and leaving them out keeps it. */
const saveSearch = (input: Omit<SaveSearch, 'roles'>) =>
  desktop.post('/onboarding/search/save', input)

export const useSaveResume = () => useSave(saveResume)
type Preferences = Parameters<typeof desktop.post<'/onboarding/resume/preferences'>>[1]
export const useSavePreferences = () =>
  useSave((input: Preferences) => desktop.post('/onboarding/resume/preferences', input))
export const useSaveSearch = () => useSave(saveSearch)
export const useSuggestSearch = () =>
  useSave<void>(() => desktop.post('/onboarding/search/suggest', {}))
export const useFinish = () => useSave<void>(() => desktop.post('/onboarding/finish', {}))
