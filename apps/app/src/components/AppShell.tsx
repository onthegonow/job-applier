import { SubmittedView } from './SubmittedView'
import { PendingEdits } from './PendingEdits'
import { PreviewBanner } from './PreviewBanner'
import { useState } from 'react'
import { ActivityTray } from './ActivityTray'
import { UpdateLink } from './AppUpdates'
import { BugReport } from './BugReport'
import { AssistantBanner } from './AssistantNotice'
import { BrowserNotice } from './BrowserNotice'
import { Logo } from './Logo'
import { RefreshButton } from './RefreshButton'
import { useArchive } from './editor/Requirements'
import { postingMissing } from '@/lib/preview'
import { SettingsLink } from './settings/SettingsLink'
import { CompanyProvider, CompanyLink } from './CompanySheet'
import { Link, Outlet, useNavigate, useRouterState } from '@tanstack/react-router'
import { ChartPie, MessagesSquare, Table2, Users, Workflow } from 'lucide-react'
import { m } from '@/i18n/messages'
import { Steps } from './layout/nav'
import { isSubmitted, DocumentBusy, useJob, useTracker, jobName } from '@/lib/tracker'
import { NativeSelect, NativeSelectOption } from '@project/blocks/ui/native-select'
import { Button } from '@project/blocks/ui/button'

export function AppShell() {
  const [documentBusy, setDocumentBusy] = useState(false)
  const [refreshed, refresh] = useState(0)
  const path = useRouterState({ select: (s) => s.location.pathname })
  const nav = useNavigate()
  const query = useTracker()
  const { job, jobs, id } = useJob()
  const home = path === '/app' || path === '/app/'
  const stats = useRouterState({ select: (s) => s.location.search.tab === 'stats' })
  const interviews = path === '/app/interviews'
  const peers = path === '/app/peers'
  const outreach = path === '/app/outreach'
  // The clinics of the Health track belong to no job, so no job is shown above them.
  const health = useRouterState({ select: (s) => s.location.search.track === 'health' })
  const workflow =
    !home &&
    !(outreach && health) &&
    !interviews &&
    !peers &&
    !['/app/workflows', '/app/rules', '/app/settings'].includes(path)
  const current = job?.downloaded ? job : undefined
  // The form is all about the posting, so without it that page can show nothing. The documents stay.
  // One that was read stays open, with any edits in it.
  const documents = ['/app/resume', '/app/letters', '/app/forms'].includes(path)
  const submitted = !!current && isSubmitted(current)
  const posting = useArchive(documents && current && !submitted ? current.id : '')
  return (
    <PendingEdits>
      <CompanyProvider>
        <div className="flex h-dvh flex-col bg-muted/40 print:block print:h-auto">
          <PreviewBanner />
          <AssistantBanner />
          <BrowserNotice />
          <header className="relative shrink-0 border-b bg-background print:hidden">
            <div className="mx-auto flex max-w-screen-2xl flex-wrap items-center gap-2 px-3 py-3 md:gap-4 md:px-6">
              <Logo className="h-5 2xl:hidden" />
              <Logo wordmark className="hidden h-7 2xl:block" />
              <div className="flex flex-wrap items-center gap-1">
                {(
                  [
                    { tab: undefined, Icon: Table2, label: m.nav__tracker() },
                    { tab: 'stats', Icon: ChartPie, label: m.nav__stats() },
                  ] as const
                ).map(({ tab, Icon, label }) => {
                  const selected = home && stats === (tab === 'stats')
                  return (
                    <Button
                      key={tab ?? 'jobs'}
                      asChild
                      variant={selected ? 'default' : 'secondary'}
                    >
                      <Link
                        to="/app"
                        search={{ tab }}
                        activeOptions={{ exact: true }}
                        aria-current={selected ? 'page' : undefined}
                      >
                        <Icon aria-hidden className="size-4" />
                        {label}
                      </Link>
                    </Button>
                  )
                })}
                <Button asChild variant={interviews ? 'default' : 'secondary'}>
                  <Link to="/app/interviews" aria-current={interviews ? 'page' : undefined}>
                    <MessagesSquare aria-hidden className="size-4" />
                    {m.nav__interviews()}
                  </Link>
                </Button>
                <Button asChild variant={peers ? 'default' : 'secondary'}>
                  <Link to="/app/peers" aria-current={peers ? 'page' : undefined}>
                    <Users aria-hidden className="size-4" />
                    {m.nav__peers()}
                  </Link>
                </Button>
              </div>
              {workflow && current && <CompanyLink jobId={current.id} />}
              {workflow && query.data && (
                <NativeSelect
                  className="max-w-52 md:max-w-64 xl:max-w-72"
                  aria-label={m.job__pick()}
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
                    .filter((j) => j.downloaded && (!j.hiddenFromTracker || j.id === current?.id))
                    .map((j) => (
                      <NativeSelectOption key={j.id} value={j.id}>
                        {current?.id === j.id ? j.title : jobName(j)}
                      </NativeSelectOption>
                    ))}
                </NativeSelect>
              )}
              <div className="ms-auto flex flex-wrap items-center gap-2">
                <ActivityTray data={query.data} current={current} />
                {workflow && current && (
                  <span className="hidden text-sm font-medium text-muted-foreground sm:block">
                    {m.flow__done({ done: current.done, total: current.total })}
                  </span>
                )}
                {/* An open document keeps its own copy, so it is opened again. */}
                <RefreshButton onRefresh={() => documents && refresh((n) => n + 1)} />
                <BugReport />
                <UpdateLink />
                <SettingsLink />
                {path === '/app/workflows' ? (
                  <Button asChild variant="link" size="sm">
                    <Link to="/app/resume" search={{ jobId: id || 'main' }}>
                      {m.nav__home()}
                    </Link>
                  </Button>
                ) : (
                  <Button asChild variant="ghost" size="sm">
                    <Link to="/app/workflows" title={m.nav__runs()}>
                      <Workflow className="size-4" />
                      <span className="hidden md:inline">{m.flow__tools()}</span>
                    </Link>
                  </Button>
                )}
              </div>
            </div>
            {workflow && current && <Steps job={current} documentBusy={documentBusy} />}
          </header>
          <main
            key={(workflow && !outreach ? path + id : path) + ':' + refreshed}
            className="min-h-0 flex-1 overflow-auto px-3 pb-6 md:px-6 print:overflow-visible"
          >
            {query.isError && workflow ? (
              <Button onClick={() => void query.refetch()}>{m.job__retry()}</Button>
            ) : query.isPending && workflow ? (
              m.job__loading()
            ) : workflow && !current && path !== '/app/resume' && !outreach ? (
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
