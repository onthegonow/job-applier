import type { ReactNode } from 'react'
import { Link } from '@tanstack/react-router'
import type { I18nString } from '@pikku/react'
import { Badge } from '@project/blocks/ui/badge'
import { Button } from '@project/blocks/ui/button'
import { asI18n, m } from '@/i18n/messages'
import { useOnboarding, workplaces } from '@/lib/onboarding'
import { searchLine, useSearchRun, useStartSearch } from '@/lib/job-search-run'
import { whatFailed } from '@/lib/preview'
import { studyLabel, studyOf, usePeerStudies } from '@/lib/peers'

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

/** Starts the search and says where it is. The app does the work, so leaving the page stops nothing. */
function SearchNow() {
  const run = useSearchRun()
  const start = useStartSearch()
  const searching = start.isPending || run?.state === 'running'
  const unclear = run?.places.some(({ state }) => state === 'needs_person')
  // A refusal to start is newer than the last run, until the next one runs.
  const refused = start.isError && !searching
  const sentences = refused
    ? [whatFailed(start.error, m.search__notStarted())]
    : run
      ? searchLine(run)
      : []
  const browser = refused || run?.stop === 'sign_in' || run?.stop === 'browser'
  return (
    <>
      <Button
        size="sm"
        className="ms-auto"
        aria-disabled={searching}
        onClick={() => {
          if (!searching) start.mutate()
        }}
      >
        {searching ? m.search__searching() : m.search__now()}
      </Button>
      <div className="flex basis-full flex-wrap items-center gap-x-2 gap-y-1 has-[>p:empty]:absolute">
        <p role="status" className="min-w-0 wrap-anywhere text-muted-foreground">
          {sentences.map((sentence) => (
            <span key={sentence}>{sentence} </span>
          ))}
        </p>
        {!searching && (browser || (unclear && !run?.stop)) && (
          <Button asChild size="inline" variant="link">
            <Link to="/app/settings" search={{ focus: browser ? 'browser' : 'search' }}>
              {refused
                ? m.search__openSettings()
                : browser
                  ? m.search__openBrowser()
                  : m.search__openPlaces()}
            </Link>
          </Button>
        )}
      </div>
    </>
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
              <Link to="/app/settings" search={{ focus: 'roles' }}>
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
            {search.targets.map(({ name: role }) => {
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
          <SearchNow />
        </>
      )}
    </section>
  )
}
