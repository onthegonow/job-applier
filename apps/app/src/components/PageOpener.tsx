import { useContext, useEffect, useEffectEvent, useLayoutEffect, useRef } from 'react'
import { useRouter, useRouterState } from '@tanstack/react-router'
import { Toaster, toast } from '@project/blocks/ui/sonner'
import { asI18n, m } from '@/i18n/messages'
import { desktop, PendingSaveContext } from '@/lib/desktop'
import { inMacApp } from '@/lib/updates'

type Answer = Parameters<typeof desktop.post<'/editor/open-page'>>[1]
type Shows = NonNullable<Answer['shows']>
type Busy = NonNullable<Shows['busy']>

const names = {
  tracker: m.nav__tracker,
  boards: m.flow__boards,
  stats: m.nav__stats,
  emails: m.mail__tab,
  clinics: m.health__tab,
  resume: m.nav__home,
  mainResumes: m.job__masters,
  letter: m.nav__letters,
  form: m.nav__forms,
  outreach: m.nav__outreach,
  interviews: m.nav__interviews,
  linkedinProfile: m.nav__peers,
  rules: m.rules__title,
  settings: m.provider__settings,
}
/** What the main thread asks an open page to show. See `PageRequest` in the app's functions. */
type Request = {
  id: string
  page: keyof typeof names
  to: string
  search: Record<string, string>
  about: string | null
}

const notice = 'open-page'
/** How long the page stays still before it counts as drawn, and how long that may take. */
const quiet = 300
const longest = 5000
/** How soon to connect again: at once after a stream that worked, or else not so often. */
const soon = 250
const later = 3000

const writes =
  'textarea, iframe, [contenteditable]:not([contenteditable="false"]), input:not([type=checkbox], [type=radio], [type=button], [type=submit], [type=file], [type=range])'
/** Whether a field is still on the page with text in it. A search can be typed again. */
const holdsText = (field: Element | undefined) =>
  !!field?.isConnected &&
  !field.matches('[type=search], [role=combobox], [role=searchbox]') &&
  !!(
    field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement
      ? field.value
      : field.textContent
  )?.trim()
const open = '[role=dialog][data-state=open], [role=alertdialog][data-state=open]'

const headings = [
  'main h1',
  'main h2, main h3, main [data-slot=card-title]',
  // A page that could not show its own content says why.
  'main [role=alert]',
  // The step of the job, in the header.
  'header nav [aria-current]',
]
/** The first heading that can be seen, or else what stands in for one. */
function heading() {
  const seen = headings
    .flatMap((each) => [...document.querySelectorAll<HTMLElement>(each)])
    .find((each) => each.checkVisibility() && each.textContent?.trim())
  return seen?.textContent?.replace(/\s+/g, ' ').trim().slice(0, 300) ?? null
}

/** Waits until `ready` and the page has stopped changing, or for as long as that may take. */
const drawn = (ready: () => boolean) =>
  new Promise<void>((done) => {
    let still: ReturnType<typeof setTimeout>
    const end = () => {
      watch.disconnect()
      clearTimeout(still)
      clearTimeout(late)
      done()
    }
    const wait = () => {
      clearTimeout(still)
      // pikku-allow-timer: Runs in the page, not in a function. `end` clears it.
      still = setTimeout(() => ready() && end(), quiet)
    }
    const watch = new MutationObserver(wait)
    // pikku-allow-timer: Runs in the page, not in a function. `end` clears it.
    const late = setTimeout(end, longest)
    watch.observe(document.body, { childList: true, subtree: true, characterData: true })
    wait()
  })

/** Follows the requests for this page, and starts again when the app's server was restarted. */
function follow(host: 'window' | 'browser', hear: (request: Request) => void) {
  let retry: ReturnType<typeof setTimeout>
  let stream: { close: () => void }
  const start = () => {
    let worked = false
    const restart = (wait: number) => {
      stream.close()
      // pikku-allow-timer: Runs in the page, not in a function. The returned function clears it.
      retry = setTimeout(start, wait)
    }
    stream = desktop.subscribeToSSE<Request | { closing: true }>(
      '/editor/open-page/' + host,
      // A server that stops waits for its open streams.
      (said) => ('closing' in said ? restart(later) : hear(said)),
      () => restart(worked ? soon : later),
      () => (worked = true),
    )
  }
  start()
  return () => {
    clearTimeout(retry)
    stream.close()
  }
}

/**
 * One tab for each browser follows: the one seen last. A browser opens only six connections to
 * the app, so a stream in every tab would leave none for the pages themselves.
 */
function followInOneTab(hear: (request: Request) => void) {
  let stop: (() => void) | undefined
  let gone = false
  const take = () => {
    if (stop || gone || document.visibilityState !== 'visible') return
    void navigator.locks
      .request(
        'job-applier:open-page',
        { steal: true },
        () =>
          new Promise<void>((release) => {
            if (gone || stop) return release()
            const end = follow('browser', hear)
            stop = () => {
              stop = undefined
              end()
              release()
            }
          }),
      )
      // Another tab was looked at, and has it now.
      .catch(() => stop?.())
  }
  take()
  document.addEventListener('visibilitychange', take)
  window.addEventListener('focus', take)
  return () => {
    gone = true
    document.removeEventListener('visibilitychange', take)
    window.removeEventListener('focus', take)
    stop?.()
  }
}

/**
 * Shows the page that the main thread asks for, and tells it what is then on screen. It never
 * leaves what the person is doing: then a notice offers the page instead. `jobId` is the job that
 * the shell shows now.
 */
export function PageOpener({ jobId }: { jobId: string | null }) {
  const router = useRouter()
  const unsaved = useContext(PendingSaveContext)
  const now = useRef({ jobId, unsaved })
  // The field last typed in, until the app itself keeps track of that change.
  const typed = useRef<Element>(undefined)
  useLayoutEffect(() => {
    now.current = { jobId, unsaved }
    if (unsaved) typed.current = undefined
  }, [jobId, unsaved])
  // What the notice offers.
  const offered = useRef<Request>(undefined)
  // A page that was opened here can put the keyboard in a field by itself. That is not the person.
  const touched = useRef(true)
  useEffect(() => {
    const touch = () => void (touched.current = true)
    const type = ({ target }: Event) => {
      if (!now.current.unsaved && target instanceof Element && target.matches(writes))
        typed.current = target
    }
    window.addEventListener('pointerdown', touch, true)
    window.addEventListener('keydown', touch, true)
    window.addEventListener('input', type, true)
    return () => {
      window.removeEventListener('input', type, true)
      window.removeEventListener('pointerdown', touch, true)
      window.removeEventListener('keydown', touch, true)
    }
  }, [])

  const busy = (): Busy | null => {
    if (now.current.unsaved || holdsText(typed.current)) return 'unsaved'
    if ([...document.querySelectorAll(open)].some((each) => each.checkVisibility())) return 'dialog'
    return touched.current && document.activeElement?.matches(writes) ? 'typing' : null
  }
  const isAt = ({ to, search: { jobId: job, ...search } }: Request) => {
    const { pathname, search: at } = router.state.location
    const has = at as Record<string, unknown>
    return (
      pathname.replace(/\/$/, '') === to &&
      (!job || (job === 'main' ? null : job) === now.current.jobId) &&
      has.tab === search.tab &&
      Object.entries(search).every(([key, value]) => String(has[key]) === value)
    )
  }
  const go = ({ to, search }: Request) => {
    touched.current = false
    // The server makes the address from its own list of pages, and each route checks it again.
    void router.navigate({ to: to as '/app', search: search as never })
  }
  const show = useEffectEvent(async (request: Request) => {
    const { id, page, about } = request
    const { yours } = await desktop.post('/editor/open-page', { id })
    if (!yours) return
    const held = isAt(request) ? null : busy()
    if (held) {
      offered.current = request
      toast(m.openPage__title({ page: names[page]() }), {
        id: notice,
        toasterId: notice,
        description: about && asI18n(about),
        duration: Infinity,
        classNames: { description: 'text-muted-foreground!' },
        action: { label: m.openPage__open(), onClick: () => go(request) },
      })
    } else {
      if (!isAt(request)) go(request)
      await drawn(() => router.state.status === 'idle' && isAt(request) && heading() !== null)
    }
    const { pathname, search } = router.state.location
    await desktop.post('/editor/open-page', {
      id,
      shows: {
        path: pathname,
        tab: search.tab ?? null,
        jobId: now.current.jobId,
        heading: heading(),
        busy: held,
      },
    })
  })
  // The notice goes once its page is open, however the person got there.
  const href = useRouterState({ select: (state) => state.location.href })
  const arrived = useEffectEvent(() => {
    if (!offered.current || !isAt(offered.current)) return
    offered.current = undefined
    toast.dismiss(notice)
  })
  useEffect(() => arrived(), [href, jobId])
  useEffect(() => {
    // Whoever asked is told when no answer comes.
    const hear = (request: Request) => void show(request).catch(() => {})
    return inMacApp() ? follow('window', hear) : followInOneTab(hear)
  }, [])
  return <Toaster id={notice} position="bottom-right" closeButton />
}
