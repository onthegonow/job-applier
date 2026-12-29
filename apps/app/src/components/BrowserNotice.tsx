import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, useRouterState } from '@tanstack/react-router'
import { Button } from '@project/blocks/ui/button'
import { m } from '@/i18n/messages'
import { browserSetupKey, readBrowserSetup, signingInEvery } from '@/lib/browser-setup'
import { desktop } from '@/lib/desktop'
import { useOnboarding } from '@/lib/onboarding'
import { whatFailed } from '@/lib/preview'

/** The pages whose work needs LinkedIn or a browser. Settings has the whole choice. */
const pages = ['/app', '/app/outreach', '/app/forms', '/app/peers']

/** Says which browser goes on, why, and what brings Job Applier's own back. */
export function BrowserNotice() {
  const client = useQueryClient()
  const here = useRouterState({ select: (s) => pages.includes(s.location.pathname) })
  const onboarding = useOnboarding().data
  const { data } = useQuery({
    queryKey: browserSetupKey,
    queryFn: readBrowserSetup,
    enabled: here,
    // A sign-in that ends or is back shows without a reload.
    refetchInterval: ({ state }) => signingInEvery(state.data) || 15_000,
  })
  const change = useMutation({
    mutationFn: (input: { signIn?: boolean; retryPerson?: boolean }) =>
      desktop.post('/browser/setup', input),
    onSuccess: (next) => client.setQueryData(browserSetupKey, next),
    onSettled: () => client.invalidateQueries({ queryKey: ['actions'] }),
  })
  if (!here || !data || data.use !== 'background' || onboarding?.complete === false) return null
  const { linkedin, startFailedAt, personProblem, signingIn } = data
  const signedOut = linkedin === 'signed_out'
  const check = linkedin === 'check'
  if (!signedOut && !check && startFailedAt === null) return null
  // LinkedIn's own check stops the work. Every other problem moves it, unless that failed too.
  const waits = !check && personProblem
  const why = signedOut
    ? m.browser__whySignedOut()
    : check
      ? m.browser__whyCheck()
      : m.browser__whyStart()
  const now = check
    ? m.browser__nowStopped()
    : personProblem === 'signed_out'
      ? m.browser__nowPersonSignedOut()
      : personProblem === 'not_connected'
        ? m.browser__nowPersonNotConnected()
        : m.browser__nowPerson()
  const ask = (input: { signIn?: boolean; retryPerson?: boolean }) =>
    !change.isPending && change.mutate(input)
  return (
    <section
      aria-label={m.browser__title()}
      className="flex shrink-0 flex-wrap items-center justify-center gap-x-3 gap-y-2 border-b bg-secondary px-3 py-2 text-sm"
    >
      <p role="status">
        {why} {signingIn ? m.browser__signingIn() : now}
      </p>
      {signedOut || check ? (
        <Button
          type="button"
          size="sm"
          aria-disabled={change.isPending}
          onClick={() => ask({ signIn: true })}
        >
          {signingIn ? m.browser__show() : m.browser__signIn()}
        </Button>
      ) : (
        <Button asChild size="sm" variant="outline">
          <Link to="/app/settings" search={{ focus: 'browser' }}>
            {m.settings__openSettings()}
          </Link>
        </Button>
      )}
      {waits && (
        <Button
          type="button"
          size="sm"
          variant="outline"
          aria-disabled={change.isPending}
          onClick={() => ask({ retryPerson: true })}
        >
          {m.browser__retryPerson()}
        </Button>
      )}
      {change.isError && (
        <p role="alert" className="text-destructive">
          {whatFailed(change.error, m.setup__failed())}
        </p>
      )}
    </section>
  )
}
