import { join } from 'node:path'
import type { Kysely } from 'kysely'
import { z } from 'zod'
import type { DB } from '#job-db/schema.gen.js'
import { jobApplierPaths, openBrowser } from '../job-applier/storage.js'
import { installedBrowser } from '../providers/detect.js'
import { browserConnection, type BrowserConnection } from './browser-connection.js'
import { pageScript, portraitAddress } from './browser-page-script.js'

/** The site the person signs in to by hand, and how its pages show whether they are. */
const site = {
  signIn: 'https://www.linkedin.com/login',
  home: 'https://www.linkedin.com/feed/',
  /** The feed and its tabs, such as /feed/foryou/. A single post under it is shown to anyone. */
  signedIn: /^\/feed(?:\/(?!update\b)|$)/,
  signedOut: /^\/(?:login|uas\/login|authwall|signup|m\/login)\b/,
  /** A code, a check for robots or a restriction. No other browser may go around one. */
  check: /^\/(?:checkpoint|uas)\b/,
}

export type Control = {
  role: string
  names: string[]
  href: string | null
  newTab: boolean
  /** A link to another page than this one. */
  leaves: boolean
  submits: boolean
  posts: boolean
  typed: boolean
  /** Its only effect is to open a menu or a list. */
  menu: boolean
}
export type Field = {
  name: string
  value: string
  files?: string[]
  /** What a combobox shows as its choice. */
  shown?: string
  checked?: boolean
}
export type PageView = {
  url: string
  title: string
  text: string
  next: number | null
}

/** `more` is the button that shows the rest of it. */
export type Section = { html: string; body: string; more: number | null }

/** What one task may do. Each says why not, or null. */
export type Leave = {
  /** The tab's name: a workflow run, or the form it holds. */
  tab: string
  /** A form stays open for the person, whatever becomes of the run. */
  keep?: boolean
  goes: (url: string) => boolean
  /** The app takes the portraits that these pages show. */
  portraits?: boolean
}

/** A person's photo from an open page, with the address of the profile it belongs to. */
export type Portrait = {
  profile: string
  /** Null when the browser did not have them any more. */
  bytes: Buffer | null
}

/**
 * Ends the task in this browser. The message is a reason that every worker may give. Only
 * `signIn`, a sign-in that is over, and `browser`, one that does not start, let it go on in another.
 */
export class NeedsPerson extends Error {
  constructor(readonly reason: 'review' | 'tab' | 'signIn' | 'browser' = 'review') {
    super(reason)
  }
}

type Tab = {
  target: string
  session: string | null
  keep: boolean
  /** Outside effects of this tab that must not happen twice. */
  done: Set<string>
  /** Where the page last tried to open a window. */
  opens: string | null
  /** The text the app put in a field, which has to be there still when it is sent. */
  entered: { ref: number; value: string } | null
  /** The LinkedIn portraits this page has loaded, by address. Null when nobody wants them. */
  images: Map<string, string> | null
  /** The last note about its portraits, so that the log says it once. */
  noted?: string
}
const Loaded = z.object({
  type: z.literal('Image'),
  requestId: z.string(),
  response: z.object({ url: z.string().regex(portraitAddress) }),
})
const table = 'jobApplierBackgroundBrowser'
/** Which addresses may be shown at all. The app's own pages never are. */
const web = (url: string) => URL.canParse(url) && new URL(url).protocol === 'https:'
const place = (url: string) => {
  if (!URL.canParse(url)) return null
  const { origin, pathname, search } = new URL(url)
  return origin + pathname.replace(/\/$/, '') + search
}
const world = 'job-applier'
/** The main thread's own tab. It belongs to no workflow run. */
export const mainTab = 'main'
const signInTab = 'sign-in'

/** Which browser the person chose, and what the background one last showed. */
export async function browserChoice(db: Kysely<DB>) {
  const row = await db.selectFrom(table).selectAll().executeTakeFirst()
  return {
    use: row ? (row.inUse ? ('background' as const) : ('person' as const)) : null,
    linkedin: row?.linkedin ?? null,
    checkedAt: row?.checkedMs ?? null,
    /** When the sign-in was found to be over. */
    expiredAt: row?.expiredMs ?? null,
    /** When the background browser did not start. Null once it does. */
    startFailedAt: row?.startFailedMs ?? null,
    /** What stopped work in the person's own browser, since `personAt`. */
    personProblem: row?.personProblem ?? null,
    personAt: row?.personMs ?? null,
  }
}

/** Whether a run has browser work that no browser can do until the person acts. */
export async function waitsForPerson(db: Kysely<DB>, runId: string) {
  const { use, personProblem } = await browserChoice(db)
  if (use !== 'background' || !personProblem) return false
  const task = await db
    .selectFrom('jobApplierAssistantTasks')
    .select('taskId')
    .where('runId', '=', runId)
    .where('state', '=', 'failed')
    .where('errorCode', '=', 'no_browser')
    .where('request', 'is not', null)
    .executeTakeFirst()
  return !!task
}

/**
 * A browser of Job Applier's own on this Mac: the installed Chrome or Brave with a folder that
 * only the app uses. The person signs in there once, by hand. Its windows stay minimized, so it
 * takes neither the focus nor the pointer, until the person asks to see one. Nothing about it is
 * disguised: a site can tell that it is automated, and may refuse it.
 */
export class BackgroundBrowser {
  private connection: Promise<BrowserConnection> | null = null
  private readonly tabs = new Map<string, Tab>()
  /** The end of the browser before this one. */
  private leaving: Promise<void> | null = null
  /** Work that is under way, so that the browser does not quit just then. */
  private busy = 0

  constructor(
    private readonly db: Kysely<DB>,
    /** More arguments for the browser. Tests keep it off the network with these. */
    private readonly args: readonly string[] = [],
  ) {}

  async inUse() {
    return (await browserChoice(this.db)).use === 'background'
  }

  async choose(use: 'background' | 'person') {
    const inUse = use === 'background' ? 1 : 0
    await this.db
      .insertInto(table)
      .values({ id: 1, inUse })
      .onConflict((c) => c.column('id').doUpdateSet({ inUse }))
      .execute()
  }

  async record(linkedin: 'signed_in' | 'signed_out' | 'check') {
    const now = Date.now()
    await this.db
      .updateTable(table)
      .set((e) => ({
        linkedin,
        checkedMs: now,
        // One sign-in ends once, however many steps find out.
        expiredMs: linkedin === 'signed_out' ? e.fn.coalesce('expiredMs', e.val(now)) : null,
        // The next time this sign-in ends, the person's own browser is tried afresh.
        ...(linkedin === 'signed_in' ? { personProblem: null, personMs: null } : {}),
      }))
      .where('id', '=', 1)
      .execute()
  }

  /** The person says that their own browser can work again. */
  async retryPerson() {
    await this.db.updateTable(table).set({ personProblem: null, personMs: null }).execute()
  }

  /** Whether it starts now. It quits again at once when it has nothing to do. */
  starts() {
    return this.during(() => this.browser()).then(
      () => true,
      () => false,
    )
  }

  /** One browser at a time, because its folder can only be used once. */
  private browser(): Promise<BrowserConnection> {
    if (this.connection) return this.connection
    const started = this.launch()
    this.connection = started
    const over = () => {
      if (this.connection !== started) return
      this.connection = null
      this.tabs.clear()
    }
    started.then(({ ended }) => ended.then(over), over)
    return started
  }

  /** Asks the browser to quit, which saves its sign-ins. The next one waits until it has. */
  private quit(connection: BrowserConnection) {
    this.connection = null
    this.tabs.clear()
    const late = AbortSignal.timeout(5000)
    late.addEventListener('abort', connection.kill)
    connection
      .send('Browser.close')
      .catch(() => undefined)
      .finally(connection.hangUp)
    this.leaving = connection.ended.then(() => late.removeEventListener('abort', connection.kill))
    return this.leaving
  }

  private async launch() {
    await this.leaving
    const failed = (at: number | null) =>
      this.db
        .updateTable(table)
        .set((e) => ({ startFailedMs: at && e.fn.coalesce('startFailedMs', e.val(at)) }))
        .where('id', '=', 1)
        .execute()
    try {
      const connection = await this.startProgram()
      await failed(null)
      return connection
    } catch {
      await failed(Date.now())
      throw new NeedsPerson('browser')
    }
  }

  private async startProgram() {
    const program = installedBrowser()
    if (!program) throw new Error('No browser is installed.')
    const child = openBrowser(program.path, join(jobApplierPaths().local, 'browser'), [
      '--remote-debugging-pipe',
      '--no-first-run',
      '--no-default-browser-check',
      '--no-startup-window',
      // Chrome gives the pages of a minimized window the lowest priority. On a busy Mac they then
      // get almost no time, and a page that is ready in a moment takes many seconds.
      '--disable-renderer-backgrounding',
      ...this.args,
    ])
    const connection = browserConnection(child, ({ method, params, sessionId }) => {
      const tab = [...this.tabs.values()].find(({ session }) => session && session === sessionId)
      if (method === 'Network.responseReceived' && tab?.images) {
        const { data } = Loaded.safeParse(params)
        if (data) tab.images.set(data.response.url, data.requestId)
      }
      if (method === 'Page.windowOpen' && tab) tab.opens = String(params.url)
      // A page's own message box would hold the page until somebody answers it.
      if (method === 'Page.javascriptDialogOpening' && tab)
        connection
          .send(
            'Page.handleJavaScriptDialog',
            // Only a form that is kept holds on to its page. Any other is left as asked.
            { accept: params.type === 'beforeunload' && !tab.keep },
            sessionId,
          )
          .catch(() => undefined)
      if (method === 'Target.targetDestroyed') this.forget(connection, String(params.targetId))
    })
    await connection.send('Target.setDiscoverTargets', { discover: true })
    return connection
  }

  /** A tab was closed, by the app or by the person. The last one ends the browser. */
  private forget(connection: BrowserConnection, target: string) {
    for (const [name, tab] of this.tabs) if (tab.target === target) this.tabs.delete(name)
    this.quitIfIdle(connection)
  }

  private quitIfIdle(connection: BrowserConnection) {
    const idle = () => !this.tabs.size && !this.busy && connection.isOpen()
    if (!idle()) return
    this.pages(connection)
      // A window that the person opened there keeps it running.
      .then((pages) => {
        if (!pages.length && idle()) void this.quit(connection)
      })
      .catch(() => undefined)
  }

  /** Keeps the browser running for the whole of one piece of work. */
  private async during<T>(work: () => Promise<T>): Promise<T> {
    this.busy += 1
    try {
      return await work()
    } finally {
      this.busy -= 1
      const connection = await this.connection?.catch(() => null)
      if (connection) this.quitIfIdle(connection)
    }
  }

  private async pages(connection: BrowserConnection) {
    const { targetInfos } = await connection.send<{
      targetInfos: { targetId: string; type: string; url: string }[]
    }>('Target.getTargets')
    return targetInfos.filter(({ type }) => type === 'page')
  }

  private async newTab(name: string, keep: boolean, shown?: string): Promise<Tab> {
    const connection = await this.browser()
    const { targetId } = await connection.send<{ targetId: string }>('Target.createTarget', {
      url: shown ?? 'about:blank',
      newWindow: true,
      ...(shown ? { background: false } : { background: true, windowState: 'minimized' }),
    })
    const tab: Tab = {
      target: targetId,
      session: null,
      keep,
      done: new Set(),
      opens: null,
      entered: null,
      images: null,
    }
    this.tabs.set(name, tab)
    return tab
  }

  private async window(connection: BrowserConnection, { target }: Tab) {
    return connection.send<{
      windowId: number
      bounds: { windowState: string }
    }>('Browser.getWindowForTarget', { targetId: target })
  }

  /** Takes hold of a tab, unless its window is open in front of the person. */
  private async hold(connection: BrowserConnection, tab: Tab): Promise<string> {
    // Asked every time: the person and a worker must never use one page at once.
    if ((await this.window(connection, tab)).bounds.windowState !== 'minimized')
      throw new NeedsPerson()
    if (tab.session) return tab.session
    const { sessionId } = await connection.send<{ sessionId: string }>('Target.attachToTarget', {
      targetId: tab.target,
      flatten: true,
    })
    tab.session = sessionId
    // A minimized page is not drawn and loads nothing more on its own. This makes it work as if it
    // were in front, without bringing it there.
    await connection.send('Emulation.setFocusEmulationEnabled', { enabled: true }, sessionId)
    await connection.send('Page.enable', {}, sessionId)
    if (tab.images) await connection.send('Network.enable', {}, sessionId)
    await connection.send('Browser.setDownloadBehavior', { behavior: 'deny' })
    return sessionId
  }

  /** Runs one call of the page script. `expression` holds numbers and JSON only. */
  private async run<T>(
    connection: BrowserConnection,
    session: string,
    expression: string,
    returnByValue = true,
  ): Promise<{ value: T; objectId?: string }> {
    const { frameTree } = await connection.send<{
      frameTree: { frame: { id: string } }
    }>('Page.getFrameTree', {}, session)
    const { executionContextId } = await connection.send<{
      executionContextId: number
    }>('Page.createIsolatedWorld', { frameId: frameTree.frame.id, worldName: world }, session)
    const call = (text: string, more = {}) =>
      connection.send<{
        result: { value: T; objectId?: string }
        exceptionDetails?: object
      }>(
        'Runtime.evaluate',
        // Without a person's gesture a page can open no window, so none can come to the front.
        {
          expression: text,
          contextId: executionContextId,
          userGesture: false,
          ...more,
        },
        session,
      )
    await call(pageScript)
    const { result, exceptionDetails } = await call(expression, {
      returnByValue,
      awaitPromise: true,
    })
    if (exceptionDetails) throw new Error('page')
    return result
  }

  /** What the page shows once it is still. A page that moves on meanwhile is read again, once. */
  private async view(leave: Leave, tab: Tab, from = 0): Promise<PageView> {
    const connection = await this.browser()
    const session = await this.hold(connection, tab)
    const read = async () => {
      await this.run(connection, session, 'jobApplier.settle()')
      return (await this.run<PageView>(connection, session, `jobApplier.read(${from})`)).value
    }
    const page = await read().catch(read)
    const { origin, pathname } = new URL(page.url)
    if (origin === new URL(site.home).origin) {
      if (site.signedOut.test(pathname)) {
        await this.record('signed_out')
        throw new NeedsPerson('signIn')
      }
      if (site.check.test(pathname)) {
        await this.record('check')
        throw new NeedsPerson()
      }
    }
    if (!web(page.url) || !leave.goes(page.url)) {
      if (!tab.keep) await this.go(connection, session, 'about:blank')
      throw new NeedsPerson('tab')
    }
    return page
  }

  private async go(connection: BrowserConnection, session: string, url: string) {
    const { errorText } = await connection.send<{ errorText?: string }>(
      'Page.navigate',
      { url },
      session,
    )
    // A download or an answer without content leaves the page as it was.
    if (errorText && errorText !== 'net::ERR_ABORTED') throw new Error('page')
  }

  /** Closes the tabs of runs that are over. Forms stay for the person. */
  private async sweep() {
    const names = [...this.tabs]
      .filter(([name, { keep }]) => !keep && name !== mainTab && name !== signInTab)
      .map(([name]) => name)
    if (!names.length) return
    const open = await this.db
      .selectFrom('workflowRuns')
      .select('workflowRunId')
      .where('workflowRunId', 'in', names)
      .where('status', 'in', ['running', 'suspended'])
      .execute()
    const live = new Set(open.map(({ workflowRunId }) => workflowRunId))
    await Promise.all(names.filter((name) => !live.has(name)).map((name) => this.close(name)))
  }

  /** A form that is already open at this address, however its tab is called. */
  private async formAt(url: string) {
    const pages = await this.pages(await this.browser())
    const at = new Set(
      pages.filter((page) => place(page.url) === place(url)).map((p) => p.targetId),
    )
    return [...this.tabs.values()].find(({ keep, target }) => keep && at.has(target))
  }

  open = (leave: Leave, url: string): Promise<PageView> =>
    this.during(() => this.openPage(leave, url))

  private async openPage(leave: Leave, url: string): Promise<PageView> {
    if (!web(url) || !leave.goes(url)) throw new NeedsPerson('tab')
    await this.sweep()
    const kept = this.tabs.get(leave.tab)?.keep ? undefined : await this.formAt(url)
    const old = this.tabs.get(leave.tab)
    if (kept && old && old !== kept) await this.close(leave.tab)
    const tab = kept ?? this.tabs.get(leave.tab) ?? (await this.newTab(leave.tab, !!leave.keep))
    this.tabs.set(leave.tab, tab)
    if (leave.keep) tab.keep = true
    if (leave.portraits) tab.images ??= new Map()
    const connection = await this.browser()
    const session = await this.hold(connection, tab)
    const page = (await this.pages(connection)).find(({ targetId }) => targetId === tab.target)
    // A form that is there is never loaded again: what was typed in it would be lost.
    if (kept || (tab.keep && page?.url !== 'about:blank')) return this.view(leave, tab)
    await this.go(connection, session, url)
    return this.view(leave, tab)
  }

  private at(leave: Leave): Tab {
    const tab = this.tabs.get(leave.tab)
    if (!tab) throw new NeedsPerson('tab')
    return tab
  }

  read = async (leave: Leave, from = 0) => this.view(leave, this.at(leave), from)

  /** Reads the page again after a moment, for one that fills in late. */
  async wait(leave: Leave, seconds = 1): Promise<PageView> {
    await this.ask(leave, `jobApplier.wait(${seconds})`).catch(() => undefined)
    return this.read(leave)
  }

  /** The part of the page under a heading. */
  section = (leave: Leave, heading: string) =>
    this.ask<Section | null>(leave, `jobApplier.section(${JSON.stringify(heading)})`)

  /**
   * The portraits that the open page shows, each with the person it certainly belongs to. They
   * are read from what the browser has loaded, so the site is asked for nothing. `note` says how
   * every picture was judged, with no name and no address of a person.
   */
  async portraits(leave: Leave): Promise<{ found: Portrait[]; note: string }> {
    const tab = this.at(leave)
    const { page, found, judged } = await this.ask<{
      page: 'profile' | 'list' | 'other'
      found: { profile: string; src: string }[]
      judged: { why: string; shape: string }[]
    }>(leave, 'jobApplier.portraits()')
    if (page === 'other') return { found: [], note: '' }
    const connection = await this.browser()
    const session = await this.hold(connection, tab)
    const read: Portrait[] = []
    for (const { profile, src } of found) {
      const bytes = await this.loaded(connection, session, tab.images?.get(src), src)
      read.push({ profile, bytes })
    }
    const counts = new Map<string, number>()
    for (const { why } of judged) counts.set(why, (counts.get(why) ?? 0) + 1)
    const refused = judged
      .filter(({ why }) => !['fits', 'tiny or hidden'].includes(why))
      .slice(0, 4)
    const note = [
      `${page}: ${judged.length} pictures`,
      [...counts].map(([why, count]) => `${count} ${why}`).join(', ') || 'none in sight',
      ...(found.length ? [] : refused.map(({ why, shape }) => `(${why}) ${shape}`)),
    ].join('; ')
    return { found: read, note }
  }

  /** Whether this note about a tab's portraits is a new one. */
  notes(leave: Leave, note: string) {
    const tab = this.at(leave)
    const isNew = !!note && tab.noted !== note
    tab.noted = note
    return isNew
  }

  /** A picture the page has loaded, or null when the browser has let go of it. */
  private async loaded(
    connection: BrowserConnection,
    session: string,
    requestId: string | undefined,
    url: string,
  ) {
    const seen =
      requestId &&
      (await connection
        .send<{
          body: string
          base64Encoded: boolean
        }>('Network.getResponseBody', { requestId }, session)
        .catch(() => null))
    if (seen && seen.base64Encoded && seen.body) return Buffer.from(seen.body, 'base64')
    // One from the cache was maybe never reported. This reads the page's own copy.
    try {
      const { frameTree } = await connection.send<{ frameTree: { frame: { id: string } } }>(
        'Page.getFrameTree',
        {},
        session,
      )
      const copy = await connection.send<{ content: string; base64Encoded: boolean }>(
        'Page.getResourceContent',
        { frameId: frameTree.frame.id, url },
        session,
      )
      return copy.base64Encoded && copy.content ? Buffer.from(copy.content, 'base64') : null
    } catch {
      return null
    }
  }

  private async ask<T>(leave: Leave, expression: string): Promise<T> {
    const connection = await this.browser()
    const session = await this.hold(connection, this.at(leave))
    return (await this.run<T>(connection, session, expression)).value
  }

  describe = (leave: Leave, ref: number) =>
    this.ask<Control | null>(leave, `jobApplier.describe(${ref})`)
  field = (leave: Leave, ref: number) => this.ask<Field | null>(leave, `jobApplier.field(${ref})`)
  markup = (leave: Leave, ref: number) =>
    this.ask<{ html: string; body: string } | null>(leave, `jobApplier.markup(${ref})`)

  /** The caller has checked the control. A page that asks for a new window gets this tab. */
  async click(leave: Leave, ref: number, { href, newTab }: Control): Promise<PageView> {
    const tab = this.at(leave)
    const connection = await this.browser()
    const session = await this.hold(connection, tab)
    tab.opens = newTab ? href : null
    if (!newTab) {
      await this.run(connection, session, `jobApplier.press(${ref})`)
      await this.run(connection, session, 'jobApplier.opened()').catch(() => undefined)
    }
    const wanted = tab.opens
    if (wanted && !tab.keep && web(wanted) && leave.goes(wanted))
      await this.go(connection, session, wanted)
    return this.view(leave, tab)
  }

  /** Puts a value in one empty field and reads it back. */
  async set(leave: Leave, ref: number, value: string) {
    const how = await this.ask<string>(leave, `jobApplier.set(${ref}, ${JSON.stringify(value)})`)
    if (how === 'type') {
      const connection = await this.browser()
      const session = await this.hold(connection, this.at(leave))
      await connection.send('Input.insertText', { text: value }, session)
    } else if (how !== 'done') return { refused: how }
    return { field: await this.field(leave, ref) }
  }

  /**
   * Puts a text in one empty field and says whether the field then holds exactly that. The app
   * compares it, so nobody has to read it back.
   */
  async enter(leave: Leave, ref: number, value: string) {
    this.at(leave).entered = null
    const { refused } = await this.set(leave, ref, value)
    if (refused) return { refused }
    await this.ask(leave, 'jobApplier.settle()').catch(() => undefined)
    this.at(leave).entered = { ref, value }
    return { exact: await this.stillEntered(leave) }
  }

  /** Whether the text the app entered is in its field now, unchanged. */
  async stillEntered(leave: Leave) {
    const { entered } = this.at(leave)
    if (!entered) return false
    const { ref, value } = entered
    return this.ask<boolean>(leave, `jobApplier.holds(${ref}, ${JSON.stringify(value)})`)
  }

  /** Gives a file field its file without a file window. Once for each `key`, whatever happened. */
  async attach(leave: Leave, ref: number, path: string, key: string) {
    const tab = this.at(leave)
    const now = await this.field(leave, ref)
    if (!now?.files) return { refused: 'This is not a file field.' }
    if (now.files.length || tab.done.has(key)) return { refused: 'filled' }
    tab.done.add(key)
    const connection = await this.browser()
    const session = await this.hold(connection, tab)
    const { objectId } = await this.run(connection, session, `jobApplier.find(${ref})`, false)
    await connection.send('DOM.setFileInputFiles', { files: [path], objectId }, session)
    return { field: await this.field(leave, ref) }
  }

  /** True the first time only. A tab that is gone has no second time either. */
  once(leave: Leave, key: string) {
    const { done } = this.at(leave)
    return !done.has(key) && !!done.add(key)
  }

  async close(name: string) {
    const tab = this.tabs.get(name)
    if (!tab || tab.keep) return
    this.tabs.delete(name)
    const connection = await this.browser()
    await connection.send('Target.closeTarget', { targetId: tab.target }).catch(() => undefined)
  }

  /** Lets go of a tab and brings its window to the front. Only the person's own click asks. */
  private async show(tab: Tab) {
    const connection = await this.browser()
    if (tab.session)
      await connection.send('Target.detachFromTarget', {
        sessionId: tab.session,
      })
    tab.session = null
    await connection.send('Browser.setDownloadBehavior', {
      behavior: 'default',
    })
    const { windowId } = await this.window(connection, tab)
    await connection.send('Browser.setWindowBounds', {
      windowId,
      bounds: { windowState: 'normal' },
    })
    await connection.send('Target.activateTarget', { targetId: tab.target })
  }

  /** Shows the form at this address, or says that it is not open here. */
  async showForm(url: string): Promise<boolean> {
    if (!(await this.connection?.catch(() => null))?.isOpen()) return false
    const tab = await this.formAt(url)
    if (tab) await this.show(tab)
    return !!tab
  }

  /** Opens the site's own sign-in page in front, for the person. */
  async signIn() {
    const tab = this.tabs.get(signInTab)
    if (tab) await this.show(tab)
    else await this.during(() => this.newTab(signInTab, false, site.signIn))
  }

  private atHome(url = '') {
    if (!URL.canParse(url)) return false
    const { origin, pathname } = new URL(url)
    return origin === new URL(site.home).origin && site.signedIn.test(pathname)
  }

  /** Opens the site's first page out of sight. A signed-out browser is sent away from it. */
  async check() {
    const leave = { tab: 'check', goes: () => true }
    try {
      const { url } = await this.open(leave, site.home)
      const signedIn = this.atHome(url)
      await this.record(signedIn ? 'signed_in' : 'signed_out')
      // The person may have gone on from the feed, so their window has not closed by itself.
      if (signedIn) await this.close(signInTab)
    } catch (error) {
      // Being sent to the sign-in page is an answer, which `view` has recorded.
      if (!(error instanceof NeedsPerson) || error.reason === 'browser') throw error
    } finally {
      await this.close(leave.tab)
    }
  }

  /** What Settings shows. Reading it opens nothing and visits no page. */
  async state() {
    const tab = this.tabs.get(signInTab)
    const connection = await this.connection?.catch(() => null)
    let signingIn = !!tab && !!connection?.isOpen()
    if (tab && signingIn) {
      const page = (await this.pages(connection!)).find(({ targetId }) => targetId === tab.target)
      if (this.atHome(page?.url)) {
        await this.record('signed_in')
        await this.close(signInTab)
        signingIn = false
      }
    }
    return {
      ...(await browserChoice(this.db)),
      browser: installedBrowser()?.name ?? null,
      signingIn,
    }
  }

  /** Quits the browser, which saves its sign-ins. Nothing happens when it is not running. */
  async stop() {
    const connection = await this.connection?.catch(() => null)
    if (connection?.isOpen()) await this.quit(connection)
    else await this.leaving
  }
}
