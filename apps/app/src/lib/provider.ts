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
    case 'unavailable':
      return m.provider__workUnavailable({ name })
    case 'unsupported':
      return m.provider__workUnsupported()
    default:
      return null
  }
}
