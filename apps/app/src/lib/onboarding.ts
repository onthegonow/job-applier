import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { desktop } from './desktop'

const read = () => desktop.post('/onboarding/read', {})
export type Onboarding = Awaited<ReturnType<typeof read>>
type Search = Parameters<typeof saveSearch>[0]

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

function useSave<Input>(mutationFn: (input: Input) => Promise<Onboarding>) {
  const client = useQueryClient()
  return useMutation({
    mutationFn,
    onMutate: () => client.cancelQueries({ queryKey: onboardingKey }),
    onSuccess: (data) => {
      client.setQueryData<Onboarding>(onboardingKey, data)
      // Estimates follow the role types, and the first-run list follows what is saved.
      void client.invalidateQueries({ queryKey: ['tracker'] })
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
const saveSearch = (input: Parameters<typeof desktop.post<'/onboarding/search/save'>>[1]) =>
  desktop.post('/onboarding/search/save', input)

export const useSaveResume = () => useSave(saveResume)
type Preferences = Parameters<typeof desktop.post<'/onboarding/resume/preferences'>>[1]
export const useSavePreferences = () =>
  useSave((input: Preferences) => desktop.post('/onboarding/resume/preferences', input))
export const useSaveSearch = () => useSave<Search>(saveSearch)
export const useSuggestSearch = () =>
  useSave<void>(() => desktop.post('/onboarding/search/suggest', {}))
export const useFinish = () => useSave<void>(() => desktop.post('/onboarding/finish', {}))
