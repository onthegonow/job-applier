import { randomUUID } from 'node:crypto'
import type { z } from 'zod'
import type { EventHubPublisher } from '@pikku/core/channel'
import type {
  PageHost,
  PageName,
  PagePlace,
  PageRequest,
  PageShows,
} from '../schemas/app/open-page.schemas.js'

type Name = z.infer<typeof PageName>
type Place = z.infer<typeof PagePlace>
type Shows = z.infer<typeof PageShows>
type Host = z.infer<typeof PageHost>

/** Each page, whether it is about a job, and what it can land on. The routes check the same. */
export const places: Record<Name, { to: Place['to']; tab?: string; job?: true; focus?: RegExp }> = {
  tracker: { to: '/app' },
  boards: { to: '/app', tab: 'boards' },
  stats: { to: '/app', tab: 'stats' },
  emails: { to: '/app', tab: 'emails', focus: /^mail:[\w:/.%~+=@-]{1,400}$/ },
  clinics: { to: '/app', tab: 'health', focus: /^clinic:[\w.-]{1,253}$/ },
  resume: { to: '/app/resume', job: true, focus: /^(?:eu|us|change:[\w:/.%~+=@-]{1,400})$/ },
  mainResumes: { to: '/app/resume' },
  letter: { to: '/app/letters', job: true },
  form: { to: '/app/forms', job: true, focus: /^field:[\w:/.%~+=@-]{1,400}$/ },
  outreach: { to: '/app/outreach', job: true, focus: /^lead:[\w:/.%~+=@-]{1,400}$/ },
  interviews: { to: '/app/interviews', focus: /^(?:reply|prep):[\w-]{1,100}$/ },
  linkedinProfile: { to: '/app/peers', focus: /^study:[\w-]{1,100}$/ },
  rules: { to: '/app/rules', focus: /^rule:[\w-]{1,100}$/ },
  settings: {
    to: '/app/settings',
    focus: /^(?:assistant|resume|roles|search|browser|ranking|branches|email|updates)$/,
  },
}

/** The address of a page. Some pages have a search value of their own for what they land on. */
export function placeOf(page: Name, jobId?: string, focus?: string): Place {
  const { to, tab } = places[page]
  const [, own, value] = /^(clinic|study):(.+)$/.exec(focus ?? '') ?? []
  return {
    to,
    search: {
      ...(tab && { tab }),
      ...(page === 'mainResumes' ? { jobId: 'main' } : jobId && { jobId }),
      ...(own
        ? { [own]: value! }
        : focus && (focus === 'eu' || focus === 'us' ? { review: focus } : { focus })),
    },
  }
}

/** Which page that is, from what the page said of itself. */
export function pageAt({ path, tab, jobId }: Shows): Name | null {
  const to = path.replace(/\/$/, '')
  if (to === '/app/resume') return jobId ? 'resume' : 'mainResumes'
  const at = (Object.keys(places) as Name[]).find(
    (name) => places[name].to === to && (places[name].tab ?? null) === tab,
  )
  return at ?? null
}

type Waiting = { take?: () => void; show: (shows: Shows) => void }

/**
 * The requests to show a page that are being answered right now. They live in memory on purpose:
 * one that outlived its call, a reload or a restart would pull the person away much later.
 */
export class OpenPages {
  #waiting = new Map<string, Waiting>()

  /** How long a page has to take a request each time it is asked, and then to show it. */
  constructor(private limits = { take: 1000, show: 8000 }) {}

  /** Asks the app's window first, and a browser tab when no window takes the request. */
  async ask(
    eventHub: EventHubPublisher | undefined,
    request: Omit<z.infer<typeof PageRequest>, 'id'>,
  ): Promise<{ host: Host; shows: Shows | undefined } | undefined> {
    const id = randomUUID()
    const taken = deferred<true>()
    const shown = deferred<Shows>()
    this.#waiting.set(id, { take: () => taken.resolve(true), show: shown.resolve })
    try {
      // Each twice, because a page may just be connecting again. Only the first one to take it counts.
      for (const host of ['window', 'window', 'browser', 'browser'] as const) {
        await eventHub?.publish(`open-page:${host}`, { ...request, id })
        if (await within(taken.promise, this.limits.take))
          return { host, shows: await within(shown.promise, this.limits.show) }
      }
      return undefined
    } finally {
      this.#waiting.delete(id)
    }
  }

  /**
   * Has every page close its stream, because the server stops. It would wait for open streams, and
   * each restart would take seconds longer. The pages connect again by themselves.
   */
  async close(eventHub: EventHubPublisher | undefined) {
    for (const host of ['window', 'browser'] as const)
      await eventHub?.publish(`open-page:${host}`, { closing: true })
  }

  /** The first page to take a request has it. Nobody gets one that is over. */
  answer(id: string, shows?: Shows): boolean {
    const request = this.#waiting.get(id)
    if (shows) {
      if (!request || request.take) return false
      request.show(shows)
      return true
    }
    if (!request?.take) return false
    request.take()
    delete request.take
    return true
  }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => (resolve = done))
  return { promise, resolve }
}

async function within<T>(answer: Promise<T>, ms: number): Promise<T | undefined> {
  const late = deferred<undefined>()
  // pikku-allow-timer: Bounds one call that a person's assistant waits for. The finally block clears it.
  const timer = setTimeout(() => late.resolve(undefined), ms)
  try {
    return await Promise.race([answer, late.promise])
  } finally {
    clearTimeout(timer)
  }
}
