import type { ReactNode } from 'react'
import { Link } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { Button } from '@project/blocks/ui/button'
import { m } from '@/i18n/messages'
import { desktop } from '@/lib/desktop'
import { useOnboarding } from '@/lib/onboarding'

const read = () => desktop.post('/editor/setup', {})
type Setup = Awaited<ReturnType<typeof read>>
type Need = Exclude<keyof Setup, 'folder'>

const useSetup = () => useQuery({ queryKey: ['setup'], queryFn: read, staleTime: 5000 })

const wording: Record<Need, (folder: string) => string> = {
  scoringProfile: () => m.mac__needsScoring(),
  resume: () => m.mac__needsResume(),
  letterProfile: (folder) => m.mac__needsLetterProfile({ file: folder + '/letter-profile.json' }),
  assistant: () => m.mac__setupAssistant(),
}

/** Where in Settings each one is set up. Cover letters start from a file of the person's own. */
const sections = { scoringProfile: 'roles', resume: 'resume', assistant: 'assistant' } as const

function Missing({ setup, needs }: { setup: Setup; needs: Need[] }) {
  return (
    <ul className="list-disc space-y-2 ps-5 wrap-anywhere">
      {needs.map((need) => (
        <li key={need}>
          <span className="me-2">{wording[need](setup.folder)}</span>
          {need !== 'letterProfile' && (
            <Button asChild size="inline" variant="link">
              <Link to="/app/settings" search={{ focus: sections[need] }}>
                {m.settings__openSettings()}
              </Link>
            </Button>
          )}
        </li>
      ))}
    </ul>
  )
}

/** Shown above an empty tracker after first-run setup: how to fill it, and what other screens need. */
export function GetStarted() {
  const { data } = useSetup()
  const onboarding = useOnboarding()
  if (onboarding.data?.complete === false) return null
  const needs = data ? (Object.keys(wording) as Need[]).filter((need) => !data[need]) : []
  return (
    <section
      aria-labelledby="get-started"
      className="space-y-3 rounded-xl border bg-background p-4 text-sm shadow-sm"
    >
      <h2 id="get-started" className="font-semibold">
        {m.mac__setupTitle()}
      </h2>
      <p>{m.mac__setupFirstJob()}</p>
      <Button asChild size="sm">
        <Link to="/app/workflows">{m.mac__setupTools()}</Link>
      </Button>
      {data && needs.length > 0 && (
        <>
          <p>{m.mac__setupMissing()}</p>
          <Missing setup={data} needs={needs} />
        </>
      )}
    </section>
  )
}

/**
 * Shows `children` once this Mac has what they need, and until then says what to add. `quiet`
 * leaves that to the page.
 */
export function Requires({
  needs,
  quiet,
  children,
}: {
  needs: Need[]
  quiet?: boolean
  children: ReactNode
}) {
  const { data, isPending, isFetching, refetch } = useSetup()
  if (isPending) return m.job__loading()
  const missing = data ? needs.filter((need) => !data[need]) : []
  // If the check itself failed, the screen reports its own errors.
  if (!data || !missing.length) return children
  if (quiet) return null
  return (
    <section
      aria-labelledby="add-first"
      className="mx-auto my-6 max-w-2xl space-y-3 rounded-xl border bg-background p-4 text-sm shadow-sm"
    >
      <h1 id="add-first" className="font-semibold">
        {m.mac__setupBefore()}
      </h1>
      <Missing setup={data} needs={missing} />
      <Button size="sm" disabled={isFetching} onClick={() => void refetch()}>
        {m.mac__setupRecheck()}
      </Button>
    </section>
  )
}
