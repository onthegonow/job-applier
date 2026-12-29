import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { I18nString } from '@pikku/react'
import { useId } from 'react'
import { Button } from '@project/blocks/ui/button'
import { Label } from '@project/blocks/ui/label'
import { RadioGroup, RadioGroupItem } from '@project/blocks/ui/radio-group'
import { m } from '@/i18n/messages'
import { browserSetupKey as key, readBrowserSetup, signingInEvery } from '@/lib/browser-setup'
import { desktop } from '@/lib/desktop'
import { onboardingKey } from '@/lib/onboarding'
import { whatFailed } from '@/lib/preview'
import { localTime } from '@/lib/provider'

type Change = {
  use?: 'background' | 'person'
  signIn?: boolean
  check?: boolean
}

/** Which browser does the browser work, and the one sign-in that Job Applier's own needs. */
export function BrowserSetup() {
  const id = useId()
  const client = useQueryClient()
  const { data, isError } = useQuery({
    queryKey: key,
    queryFn: readBrowserSetup,
    refetchInterval: ({ state }) => signingInEvery(state.data),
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
  const { browser, linkedin, checkedAt, signingIn } = data
  if (!browser) return <p>{m.browser__none()}</p>
  const use = (change.isPending && change.variables.use) || data.use
  const signedIn = linkedin === 'signed_in'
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
      ? m.browser__signedIn({ date: localTime(checkedAt ?? 0) })
      : linkedin === 'signed_out'
        ? m.browser__signedOut()
        : linkedin === 'check'
          ? m.browser__whyCheck()
          : m.browser__unknown()
  const options = [
    ['background', m.browser__use(), m.settings__browserUseHelp({ name: browser })],
    ['person', m.browser__keep(), m.settings__browserKeepHelp()],
  ] as const
  return (
    <section className="space-y-4">
      <h3 id={id} className="font-semibold">
        {m.settings__browserQuestion()}
      </h3>
      <RadioGroup
        aria-labelledby={id}
        value={use ?? ''}
        onValueChange={(next) =>
          !change.isPending && change.mutate({ use: next as 'background' | 'person' })
        }
      >
        {options.map(([value, label, help]) => (
          <div key={value} className="flex items-start gap-3">
            <RadioGroupItem
              id={id + value}
              value={value}
              aria-describedby={id + value + 'help'}
              className="mt-0.5"
            />
            <div className="min-w-0 space-y-1">
              <Label htmlFor={id + value}>{label}</Label>
              <p id={id + value + 'help'} className="text-muted-foreground">
                {help}
              </p>
            </div>
          </div>
        ))}
      </RadioGroup>
      {use !== 'person' && <p className="text-xs text-muted-foreground">{m.browser__rules()}</p>}
      {use === 'background' && (
        <div className="space-y-3">
          <p role="status">{change.isPending ? m.browser__working() : status}</p>
          <div className="flex flex-wrap gap-2">
            {!signedIn &&
              button(signingIn ? m.browser__show() : m.browser__signIn(), { signIn: true }, true)}
            {!signingIn && button(m.browser__check(), { check: true })}
          </div>
          <p className="text-xs text-muted-foreground">{m.browser__forms()}</p>
        </div>
      )}
      {change.isError && (
        <p role="alert" className="text-destructive">
          {whatFailed(change.error, m.setup__failed())}
        </p>
      )}
    </section>
  )
}
