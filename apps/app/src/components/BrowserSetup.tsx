import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { I18nString } from '@pikku/react'
import { Button } from '@project/blocks/ui/button'
import { m } from '@/i18n/messages'
import { desktop } from '@/lib/desktop'
import { onboardingKey } from '@/lib/onboarding'
import { whatFailed } from '@/lib/preview'

const key = ['browser-setup']
type Change = {
  use?: 'background' | 'person'
  signIn?: boolean
  check?: boolean
}

/** Which browser does the browser work, and the one sign-in that Job Applier's own needs. */
export function BrowserSetup() {
  const client = useQueryClient()
  const { data, isError } = useQuery({
    queryKey: key,
    queryFn: () => desktop.post('/browser/setup', {}),
    // The sign-in window closes by itself once the person is signed in.
    refetchInterval: ({ state }) => (state.data?.signingIn ? 2000 : false),
  })
  const change = useMutation({
    mutationFn: (input: Change) => desktop.post('/browser/setup', input),
    onSuccess: (next) => client.setQueryData(key, next),
    onSettled: () => {
      void client.invalidateQueries({ queryKey: onboardingKey })
      void client.invalidateQueries({ queryKey: ['actions'] })
    },
  })
  if (!data) return isError ? <p role="alert">{m.flow__error()}</p> : null
  const { use, browser, linkedin, checkedAt, signingIn } = data
  if (!browser) return <p>{m.browser__none()}</p>
  const signedIn = linkedin === 'signed_in'
  const own = use === 'background'
  // The same buttons stay in place and are never disabled, so that none loses the focus.
  const button = (label: I18nString, input: Change, main = false) => (
    <Button
      type="button"
      size="sm"
      variant={main ? 'default' : 'outline'}
      aria-disabled={change.isPending}
      onClick={() => !change.isPending && change.mutate(input)}
    >
      {label}
    </Button>
  )
  const status = signingIn
    ? m.browser__signingIn()
    : signedIn
      ? m.browser__signedIn({ date: new Date(checkedAt ?? 0).toLocaleString() })
      : linkedin === 'signed_out'
        ? m.browser__signedOut()
        : m.browser__unknown()
  return (
    <div className="space-y-3">
      <p>{m.browser__help({ name: browser })}</p>
      {use && <p role="status">{own ? status : m.browser__person()}</p>}
      {!own && <p className="text-xs text-muted-foreground">{m.browser__rules()}</p>}
      <div className="flex flex-wrap gap-2">
        {own
          ? !signedIn &&
            button(signingIn ? m.browser__show() : m.browser__signIn(), { signIn: true }, true)
          : button(m.browser__use(), { use: 'background', signIn: !signedIn }, true)}
        {own && !signingIn && button(m.browser__check(), { check: true })}
        {use !== 'person' && button(m.browser__keep(), { use: 'person' })}
      </div>
      {own && <p className="text-xs text-muted-foreground">{m.browser__forms()}</p>}
      {change.isPending && <p role="status">{m.browser__working()}</p>}
      {change.isError && (
        <p role="alert" className="text-destructive">
          {whatFailed(change.error, m.setup__failed())}
        </p>
      )}
    </div>
  )
}
