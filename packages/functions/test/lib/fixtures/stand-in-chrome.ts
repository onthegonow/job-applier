// A program that answers the DevTools calls the background browser makes, from a few made-up
// pages, so its rules can be tested without starting Chrome. It keeps its sign-in in the browser's
// folder and only saves it when it is asked to quit, as Chrome does. It draws nothing: whether the
// page script works on a real page is for the test that starts a real browser.
import { writeFileSync } from 'node:fs'
import { scratchFile } from './synthetic.js'

export type StandInPage = {
  title?: string
  text?: string
  /** The part of the page under any heading. */
  section?: { html: string; body: string }
  /**
   * The page is replaced once after it was opened, at the first wait: every control gets a new
   * number, and what a press had opened is closed again.
   */
  rebuilds?: boolean
  /** Where it leads when a text is typed in it. */
  typed?: Record<string, string>
  /** `opens`: pressing it asks for a window. `href` with `newTab`: a link that does. */
  controls?: {
    name: string
    role?: string
    /** Its whole text, with the line breaks. */
    value?: string
    /** What the page's text says after its name. */
    notes?: string
    /** The same, but only once the page was replaced. */
    later?: string
    /** Lines of text before it. */
    under?: string
    /** Every control is replaced just before the first press of this one. */
    dies?: boolean
    href?: string
    newTab?: boolean
    opens?: string
    /** Pressing it changes the address, as a page does without loading anew. */
    to?: string
  }[]
  signs?: 'in' | 'out'
  /** The address cannot be opened. */
  fails?: boolean
  /** Where a signed-out browser is sent instead. */
  otherwise?: string
  /** Where a signed-in one is sent on to. */
  onward?: string
}

const program = String.raw`
const fs = require('node:fs')
const folder = process.argv.find((each) => each.startsWith('--user-data-dir=')).slice(16)
const cookie = folder + '/signed-in'
fs.writeFileSync(folder + '/arguments.json', JSON.stringify(process.argv.slice(2)))
let signedIn = fs.existsSync(cookie)
const tabs = new Map()
let last = 0
const send = (message) => fs.writeSync(4, JSON.stringify(message) + '\0')
// A page is found by its path. One that also names parts of the query comes first.
const pageAt = (url) => {
  if (!URL.canParse(url)) return {}
  const { pathname, searchParams } = new URL(url)
  const fits = Object.keys(pages).filter((key) => {
    const at = new URL(key, url)
    return at.pathname === pathname && [...at.searchParams].every(([name, value]) => searchParams.get(name) === value)
  })
  return pages[fits.sort((a, b) => b.length - a.length)[0]] ?? {}
}
const go = (tab, url) => {
  Object.assign(tab, { url, opened: url, built: false, first: 0, typed: null })
  if (url === 'about:blank') return
  const page = pageAt(url)
  if (page.otherwise && !signedIn) return go(tab, new URL(page.otherwise, url).href)
  if (page.onward && signedIn) return go(tab, new URL(page.onward, url).href)
  if (page.signs) signedIn = page.signs === 'in'
}
const evaluate = (tab, expression, emit) => {
  const [, name, given] = /^jobApplier\.(\w+)\((\d*)/.exec(expression) ?? []
  if (name === 'wait' && pageAt(tab.opened).rebuilds && !tab.built) {
    tab.url = tab.opened
    tab.built = true
    tab.first += 100
  }
  const page = pageAt(tab.url)
  const controls = page.controls ?? []
  if (name === 'describe' && controls[given - 1 - tab.first]?.dies && !tab.died) {
    tab.died = true
    tab.first += 100
  }
  const control = controls[given - 1 - tab.first]
  if (name === 'read') {
    const lines = controls.map((each, i) => (each.under ? each.under + '\n' : '') + '[' + (i + 1 + tab.first) + '] ' + (each.role ?? 'button') + ' ' + JSON.stringify(each.name) + (each.notes ?? '') + ((tab.built && each.later) || ''))
    return { url: tab.url, title: page.title ?? 'Fixture', text: [page.text ?? '', ...lines].join('\n'), next: null }
  }
  if (name === 'press' && control.opens) emit('Page.windowOpen', { url: new URL(control.opens, tab.url).href })
  if (name === 'press' && control.to) tab.url = new URL(control.to, tab.url).href
  if (name === 'field' && !control) return null
  if (name === 'field') return { name: control.name, value: (control.role === 'textbox' && tab.typed) || (control.value ?? control.name) }
  if (name === 'section') return page.section ? { ...page.section, more: null } : null
  if (name === 'set') return control ? 'type' : 'refused'
  if (name !== 'describe') return
  if (!control) return null
  const href = control.href ? new URL(control.href, tab.url).href : null
  return { role: 'button', names: [control.name], href, newTab: !!control.newTab, leaves: !!href, submits: false, posts: false, typed: false }
}
const calls = {
  'Target.createTarget': ({ url }) => {
    const tab = { url: '', windowState: 'minimized' }
    tabs.set('target-' + ++last, tab)
    go(tab, url)
    return { targetId: 'target-' + last }
  },
  'Target.getTargets': () => ({ targetInfos: [...tabs].map(([targetId, { url }]) => ({ targetId, url, type: 'page' })) }),
  'Target.attachToTarget': ({ targetId }) => ({ sessionId: targetId }),
  'Browser.getWindowForTarget': ({ targetId }) => ({ windowId: 1, bounds: { windowState: tabs.get(targetId).windowState } }),
  'Page.getFrameTree': () => ({ frameTree: { frame: { id: 'frame' } } }),
  'Page.createIsolatedWorld': () => ({ executionContextId: 1 }),
  'Page.navigate': ({ url }, tab) => pageAt(url).fails ? { errorText: 'net::ERR_FAILED' } : (go(tab, url), {}),
  'Input.insertText': ({ text }, tab) => {
    const to = pageAt(tab.url).typed?.[text]
    tab.typed = text
    if (to) tab.url = new URL(to, tab.url).href
    return {}
  },
  'Runtime.evaluate': ({ expression }, tab, emit) => ({ result: { value: evaluate(tab, expression, emit) } }),
}
const answer = ({ id, method, params, sessionId }) => {
  const emit = (event, data) => send({ method: event, params: data, sessionId })
  send({ id, result: calls[method]?.(params, tabs.get(sessionId), emit) ?? {} })
  if (method === 'Target.closeTarget') {
    tabs.delete(params.targetId)
    send({ method: 'Target.targetDestroyed', params })
  }
  if (method !== 'Browser.close') return
  signedIn ? fs.writeFileSync(cookie, '') : fs.rmSync(cookie, { force: true })
  process.exit(0)
}
let rest = ''
fs.createReadStream(null, { fd: 3 }).setEncoding('utf8').on('data', (text) => {
  const messages = (rest + text).split('\0')
  rest = messages.pop()
  for (const message of messages) answer(JSON.parse(message))
}).on('end', () => process.exit(0))
`

/** The program's code, for these pages. */
export const chromeProgram = (pages: Record<string, StandInPage>) =>
  `const pages = ${JSON.stringify(pages)}\n` + program

/** Writes the program and returns its path, for `JOB_APPLIER_BROWSER_BIN`. */
export function standInChrome(pages: Record<string, StandInPage>) {
  const file = scratchFile('-browser')
  const start = `#!${process.execPath} --no-env-file\n`
  writeFileSync(file, start + chromeProgram(pages), { mode: 0o755 })
  return file
}
