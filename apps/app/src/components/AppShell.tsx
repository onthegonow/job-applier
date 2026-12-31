import { SubmittedView } from './SubmittedView'
import { PendingEdits } from './PendingEdits'
import { PreviewBanner } from './PreviewBanner'
import { useState, type ReactNode } from 'react'
import { ActivityTray } from './ActivityTray'
import { AssistantBanner } from './AssistantNotice'
import { BrowserNotice } from './BrowserNotice'
import { HeaderTools } from './HeaderTools'
import { Logo } from './Logo'
import { useArchive } from './editor/Requirements'
import { postingMissing } from '@/lib/preview'
import { CompanyProvider } from './CompanySheet'
import { Link, Outlet, useNavigate, useRouterState } from '@tanstack/react-router'
import { ChartPie, Linkedin, MessagesSquare, Table2, Users, type LucideIcon } from 'lucide-react'
import { m } from '@/i18n/messages'
import { Steps } from './layout/nav'
import { isSubmitted, DocumentBusy, useJob, useTracker, jobName } from '@/lib/tracker'
import { NativeSelect, NativeSelectOption } from '@project/blocks/ui/native-select'
import { Button } from '@project/blocks/ui/button'
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '@project/blocks/ui/tooltip'

// From which width a link shows its name. Below it the icon stands alone, and says the name on
// hover and focus.
const reveal = {
  md: 'hidden md:inline',
  lg: 'hidden lg:inline',
}

type Reveal = keyof typeof reveal

/** Says a link's name on hover and focus while only its icon shows. */
function Named({ label, from, children }: { label: string; from: Reveal; children: ReactNode }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      {from === 'md' ? (
        <TooltipContent className="md:hidden">{label}</TooltipContent>
      ) : (
        <TooltipContent className="lg:hidden">{label}</TooltipContent>
      )}
    </Tooltip>
  )
}

/** A link's icon and name. The header is one row at every width, so the name gives way first. */
const face = (Icon: LucideIcon, label: string, from: Reveal) => (
  <>
    <Icon aria-hidden />
    <span className={reveal[from]}>{label}</span>
  </>
)

export function AppShell() {
  const [documentBusy, setDocumentBusy] = useState(false)
  const path = useRouterState({ select: (s) => s.location.pathname })
  const nav = useNavigate()
  const query = useTracker()
  const { job, jobs, id } = useJob()
  const home = path === '/app' || path === '/app/'
  const stats = useRouterState({ select: (s) => s.location.search.tab === 'stats' })
  const interviews = path === '/app/interviews'
  const peers = path === '/app/peers'
  const workflow =
    !home &&
    !interviews &&
    !peers &&
    !['/app/workflows', '/app/rules', '/app/settings'].includes(path)
  const current = job?.downloaded ? job : undefined
  // The form is all about the posting, so without it that page can show nothing. The documents stay.
  // One that was read stays open, with any edits in it.
  const documents = ['/app/resume', '/app/letters', '/app/forms'].includes(path)
  const submitted = !!current && isSubmitted(current)
  const posting = useArchive(documents && current && !submitted ? current.id : '')
  // The job in the header, on the pages that are about one.
  const about = workflow ? current : undefined
  const wide = about ? 'lg' : 'md'
  // The select shows the title alone, so its name says the company too.
  const named = current && m.job__pickNamed({ title: current.title, company: current.company })
  return (
    <PendingEdits>
      <CompanyProvider>
        <div className="flex h-dvh flex-col bg-muted/40 print:block print:h-auto">
          <PreviewBanner />
          <AssistantBanner />
          <BrowserNotice />
          <header className="relative shrink-0 border-b bg-background print:hidden">
            <TooltipProvider>
              <div className="mx-auto flex h-12 max-w-screen-2xl items-center gap-1.5 px-3 sm:gap-2 md:px-6">
                {/* A job's pages need the room for the job itself. */}
                <Logo className={about ? 'h-5 max-sm:hidden 2xl:hidden' : 'h-5 2xl:hidden'} />
                <Logo wordmark className="hidden h-6 2xl:block" />
                <nav aria-label={m.app__name()} className="flex shrink-0 items-center gap-1">
                  {(
                    [
                      { tab: undefined, Icon: Table2, label: m.nav__tracker() },
                      { tab: 'stats', Icon: ChartPie, label: m.nav__stats() },
                    ] as const
                  ).map(({ tab, Icon, label }) => {
                    const selected = home && stats === (tab === 'stats')
                    return (
                      <Named key={tab ?? 'jobs'} label={label} from={wide}>
                        <Button asChild size="sm" variant={selected ? 'default' : 'secondary'}>
                          <Link
                            to="/app"
                            search={{ tab }}
                            activeOptions={{ exact: true }}
                            aria-label={label}
                            aria-current={selected ? 'page' : undefined}
                          >
                            {face(Icon, label, wide)}
                          </Link>
                        </Button>
                      </Named>
                    )
                  })}
                  <Named label={m.nav__interviews()} from={wide}>
                    <Button asChild size="sm" variant={interviews ? 'default' : 'secondary'}>
                      <Link
                        to="/app/interviews"
                        aria-label={m.nav__interviews()}
                        aria-current={interviews ? 'page' : undefined}
                      >
                        {face(MessagesSquare, m.nav__interviews(), wide)}
                      </Link>
                    </Button>
                  </Named>
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Button asChild size="sm" variant={peers ? 'default' : 'secondary'}>
                        <Link
                          to="/app/peers"
                          aria-label={m.nav__peers()}
                          aria-current={peers ? 'page' : undefined}
                        >
                          <Linkedin aria-hidden />
                          <Users aria-hidden className="max-sm:hidden" />
                        </Link>
                      </Button>
                    </TooltipTrigger>
                    <TooltipContent>{m.nav__peers()}</TooltipContent>
                  </Tooltip>
                </nav>
                {workflow && query.data && (
                  <div className="min-w-16 shrink">
                    <NativeSelect
                      size="sm"
                      className="max-w-96"
                      aria-label={named ?? m.job__pick()}
                      title={named}
                      value={current?.id ?? 'main'}
                      onChange={(event) => {
                        const next = event.currentTarget.value
                        void nav({
                          to:
                            next === 'main'
                              ? '/app/resume'
                              : (path as
                                  | '/app/resume'
                                  | '/app/letters'
                                  | '/app/forms'
                                  | '/app/outreach'),
                          search: { jobId: next },
                        })
                      }}
                    >
                      <NativeSelectOption value="main">{m.job__masters()}</NativeSelectOption>
                      {jobs
                        .filter(
                          (j) => j.downloaded && (!j.hiddenFromTracker || j.id === current?.id),
                        )
                        .map((j) => (
                          <NativeSelectOption key={j.id} value={j.id}>
                            {current?.id === j.id ? j.title : jobName(j)}
                          </NativeSelectOption>
                        ))}
                    </NativeSelect>
                  </div>
                )}
                <div className="ms-auto flex shrink-0 items-center gap-1.5 sm:gap-2">
                  {about && (
                    <p className="text-sm font-medium text-muted-foreground tabular-nums max-md:hidden">
                      <span className="xl:hidden" aria-hidden>
                        {m.flow__doneShort({
                          done: about.done,
                          total: about.total,
                        })}
                      </span>
                      <span className="max-xl:sr-only">
                        {m.flow__done({ done: about.done, total: about.total })}
                      </span>
                    </p>
                  )}
                  <ActivityTray data={query.data} current={current} />
                  <HeaderTools />
                </div>
              </div>
            </TooltipProvider>
            {about && <Steps job={about} documentBusy={documentBusy} />}
          </header>
          <main
            key={workflow ? path + id : path}
            className="min-h-0 flex-1 overflow-auto px-3 pb-6 md:px-6 print:overflow-visible"
          >
            {query.isError && workflow ? (
              <Button onClick={() => void query.refetch()}>{m.job__retry()}</Button>
            ) : query.isPending && workflow ? (
              m.job__loading()
            ) : workflow && !current && path !== '/app/resume' ? (
              <Button asChild variant="link">
                <Link to="/app">{m.nav__tracker()}</Link>
              </Button>
            ) : current && submitted && documents ? (
              <SubmittedView job={current} path={path} />
            ) : path === '/app/forms' && !posting.data && postingMissing(posting.error) ? (
              <section role="alert" className="mx-auto my-6 max-w-2xl space-y-3 text-sm">
                <p>{m.job__postingMissing()}</p>
                <Button size="sm" variant="outline" onClick={() => void posting.refetch()}>
                  {m.job__retry()}
                </Button>
              </section>
            ) : (
              <DocumentBusy.Provider value={setDocumentBusy}>
                <Outlet />
              </DocumentBusy.Provider>
            )}
          </main>
        </div>
      </CompanyProvider>
    </PendingEdits>
  )
}
