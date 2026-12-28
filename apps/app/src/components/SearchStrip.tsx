import type { ReactNode } from 'react'
import { Link } from '@tanstack/react-router'
import type { I18nString } from '@pikku/react'
import { Badge } from '@project/blocks/ui/badge'
import { Button } from '@project/blocks/ui/button'
import { asI18n, m } from '@/i18n/messages'
import { useOnboarding } from '@/lib/onboarding'
import { studyLabel, studyOf, usePeerStudies } from '@/lib/peers'
import { workplaces } from './Onboarding'

function Group({ label, children }: { label: I18nString; children: ReactNode }) {
  return (
    <div role="group" aria-label={label} className="flex flex-wrap items-center gap-x-2 gap-y-1">
      <span aria-hidden className="text-xs text-muted-foreground">
        {label}
      </span>
      {children}
    </div>
  )
}

/** What the saved job search looks for, with the way to each role's examples. */
export function SearchStrip() {
  const { data, isError, refetch } = useOnboarding()
  const studies = usePeerStudies().data?.studies
  if (!data && !isError) return null
  const search = data?.search
  return (
    <section
      aria-labelledby="search-strip"
      className="mb-3 flex flex-wrap items-center gap-x-5 gap-y-2 rounded-xl border bg-background px-3 py-2 text-sm shadow-sm"
    >
      <h2 id="search-strip" className="font-semibold">
        {m.peers__stripTitle()}
      </h2>
      {!data ? (
        <div role="alert" className="flex flex-wrap items-center gap-2">
          {m.peers__stripFailed()}
          <Button size="sm" variant="outline" onClick={() => void refetch()}>
            {m.job__retry()}
          </Button>
        </div>
      ) : !search?.roles.length ? (
        <div className="flex flex-wrap items-center gap-2">
          {m.peers__stripEmpty()}
          {data.complete ? (
            <Button asChild size="sm" variant="outline">
              <Link to="/app" search={{ focus: 'assistant' }}>
                {m.peers__stripSetup()}
              </Link>
            </Button>
          ) : (
            <span>{m.peers__stripSteps()}</span>
          )}
        </div>
      ) : (
        <>
          <Group label={m.peers__stripRoles()}>
            {search.roles.map((role) => {
              const study = studyOf(studies, role)
              const state = study && studyLabel(study)
              return (
                <span key={role} className="inline-flex max-w-full flex-wrap items-center gap-1.5">
                  <Badge className="max-w-full whitespace-normal">{asI18n(role)}</Badge>
                  <Button asChild size="inline" variant="link">
                    <Link
                      to="/app/peers"
                      search={{ role }}
                      aria-label={
                        state ? m.peers__seeForState({ role, state }) : m.peers__seeFor({ role })
                      }
                      className="text-xs"
                    >
                      {state ? m.peers__seeState({ state }) : m.peers__see()}
                    </Link>
                  </Button>
                </span>
              )
            })}
          </Group>
          <Group label={m.peers__stripPlaces()}>
            {(search.locations.length ? search.locations : [m.peers__stripAnyPlace()]).map(
              (place) => (
                <Badge key={place} variant="secondary" className="max-w-full whitespace-normal">
                  {asI18n(place)}
                </Badge>
              ),
            )}
          </Group>
          <Group label={m.peers__stripWorkplaces()}>
            {(search.workplaces.length
              ? search.workplaces.map((each) => workplaces[each]())
              : [m.peers__stripAnyWorkplace()]
            ).map((name) => (
              <Badge key={name} variant="outline">
                {name}
              </Badge>
            ))}
          </Group>
        </>
      )}
    </section>
  )
}
