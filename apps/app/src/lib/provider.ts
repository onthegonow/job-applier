import { useQuery } from '@tanstack/react-query'
import { m } from '@/i18n/messages'
import { desktop } from '@/lib/desktop'

export const assistantKey = ['assistant-setup']
export const readAssistants = () => desktop.post('/assistant/setup', {})
export type Setup = Awaited<ReturnType<typeof readAssistants>>
export type Assistant = Setup['assistants'][number]

/** The person's assistant. `watch` keeps up with a setup screen that is open. */
export function useAssistants(watch = false) {
  return useQuery({
    queryKey: assistantKey,
    queryFn: readAssistants,
    staleTime: 30_000,
    refetchInterval: ({ state }) =>
      watch || state.data?.assistants.some((each) => each.state === 'checking') ? 3000 : 30_000,
    retry: 1,
  })
}

/**
 * Whether there is no assistant that work could go to. While the answer is unknown it is false:
 * the server refuses such work itself.
 */
export function useAutomationRefusal() {
  const { data } = useAssistants()
  return !!data && !data.active
}

export const localTime = (time: number) =>
  new Date(time).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })

/** What stands in the way of an assistant, and what to do about it. */
export const assistantProblem = ({ name, fix, resumeAt }: Assistant) =>
  fix && m[fix]({ name, when: localTime(resumeAt ?? 0) })

/** The assistants whose plugin the person depends on: the main thread's, then the one in use. */
export const pluginsInUse = ({ assistants, mainThread, chosen, about }: Setup) =>
  [...new Set([mainThread?.assistant, chosen ?? about])].flatMap((id) =>
    assistants.filter((each) => each.id === id && each.installed),
  )

/** The one whose plugin is to be updated now, if any. */
export const outdatedPlugin = (setup: Setup) =>
  pluginsInUse(setup).find(({ tools }) => tools === 'out_of_date')

/** What is left for the person to do after an update of this assistant's plugin. */
export function afterPluginUpdate({ assistants, mainThread }: Setup, id: string) {
  const { name, uploaded } = assistants.find((each) => each.id === id)!
  if (uploaded) return m.provider__toolsUploaded({ name })
  return mainThread?.assistant === id && mainThread.state === 'old_plugin'
    ? m.provider__toolsUpdatedNewThread({ name })
    : m.provider__toolsUpdated({ name })
}

/** Why writing or a review stopped, when the assistant is the reason. */
export function workProblem(
  code: string | null | undefined,
  assistant?: string,
  resumeAt?: number,
) {
  const name = assistant ?? m.provider__theAssistant()
  switch (code) {
    case 'signed_out':
      return m.provider__workSignedOut({ name })
    case 'quota':
      return resumeAt
        ? m.provider__workQuotaUntil({ name, when: localTime(resumeAt) })
        : m.provider__workQuota({ name })
    case 'timeout':
      return m.provider__workTimeout({ name })
    case 'invalid_output':
      return m.provider__workInvalid({ name })
    case 'needs_user':
      return m.provider__workDeclined({ name })
    case 'unavailable':
      return m.provider__workUnavailable({ name })
    case 'unsupported':
      return m.provider__workUnsupported()
    default:
      return null
  }
}
