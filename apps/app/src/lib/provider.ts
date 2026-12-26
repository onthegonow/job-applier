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
      watch || state.data?.assistants.some((each) => each.state === 'checking') ? 3000 : false,
    retry: 1,
  })
}

/**
 * Why mail, LinkedIn and form filling cannot run now, or null. While the answer is unknown it
 * is null too: the server refuses such work itself.
 */
export function useAutomationRefusal() {
  const { data } = useAssistants()
  if (!data) return null
  const active = data.assistants.find((each) => each.id === data.active)
  if (!active) return { name: null }
  return active.automation ? null : { name: active.name }
}

const when = (time: number) => new Date(time).toLocaleString()

/** What stands in the way of an assistant, and what to do about it. */
export function assistantProblem({
  name,
  problem,
  resumeAt,
}: Pick<Assistant, 'name' | 'problem' | 'resumeAt'>) {
  switch (problem) {
    case 'not_installed':
      return m.provider__fixInstall({ name })
    case 'cannot_open':
      return m.provider__fixOpen({ name })
    case 'signed_out':
      return m.provider__fixSignIn({ name })
    case 'no_plugin':
      return m.provider__fixPlugin({ name })
    case 'no_thread':
      return m.provider__fixThread({ name })
    case 'not_listening':
      return m.provider__fixListening({ name })
    case 'quota':
      return resumeAt
        ? m.provider__fixQuotaUntil({ name, when: when(resumeAt) })
        : m.provider__fixQuota({ name })
    case 'timeout':
      return m.provider__fixTimeout({ name })
    default:
      return m.provider__fixAnswer({ name })
  }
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
        ? m.provider__workQuotaUntil({ name, when: when(resumeAt) })
        : m.provider__workQuota({ name })
    case 'timeout':
      return m.provider__workTimeout({ name })
    case 'invalid_output':
      return m.provider__workInvalid({ name })
    case 'unavailable':
      return m.provider__workUnavailable({ name })
    case 'unsupported':
      return m.provider__workUnsupported()
    default:
      return null
  }
}
