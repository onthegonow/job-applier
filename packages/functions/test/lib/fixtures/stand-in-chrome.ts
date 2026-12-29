// A program that answers the DevTools calls the background browser makes, from a few made-up
// pages, so its rules can be tested without starting Chrome. It keeps its sign-in in the browser's
// folder and only saves it when it is asked to quit, as Chrome does. It draws nothing: whether the
// page script works on a real page is for the test that starts a real browser.
import { writeFileSync } from 'node:fs'
import { scratchFile } from './synthetic.js'

export type StandInPage = {
  text?: string
  /** `opens`: pressing it asks for a window. `href` with `newTab`: a link that does. */
  controls?: { name: string; href?: string; newTab?: boolean; opens?: string }[]
  signs?: 'in' | 'out'
  /** Where a signed-out browser is sent instead. */
  otherwise?: string
  /** Where a signed-in one is sent on to. */
  onward?: string
}

const program = String.raw`
const fs = require('node:fs')
const cookie = process.argv.find((each) => each.startsWith('--user-data-dir=')).slice(16) + '/signed-in'
let signedIn = fs.existsSync(cookie)
const tabs = new Map()
let last = 0
const send = (message) => fs.writeSync(4, JSON.stringify(message) + '\0')
const go = (tab, url) => {
  tab.url = url
  if (url === 'about:blank') return
  const page = pages[new URL(url).pathname] ?? {}
  if (page.otherwise && !signedIn) return go(tab, new URL(page.otherwise, url).href)
  if (page.onward && signedIn) return go(tab, new URL(page.onward, url).href)
  if (page.signs) signedIn = page.signs === 'in'
}
const evaluate = (tab, expression, emit) => {
  const [, name, given] = /^jobApplier\.(\w+)\((\d*)/.exec(expression) ?? []
  const page = pages[URL.canParse(tab.url) ? new URL(tab.url).pathname : ''] ?? {}
  const controls = page.controls ?? []
  const control = controls[given - 1]
  if (name === 'read') {
    const lines = controls.map((each, i) => '[' + (i + 1) + '] button ' + JSON.stringify(each.name))
    return { url: tab.url, title: 'Fixture', text: [page.text ?? '', ...lines].join('\n'), next: null }
  }
  if (name === 'press' && control.opens) emit('Page.windowOpen', { url: new URL(control.opens, tab.url).href })
  if (name === 'field') return control ? { name: control.name, value: control.name } : null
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
  'Page.navigate': ({ url }, tab) => (go(tab, url), {}),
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

/** Writes the program and returns its path, for `JOB_APPLIER_BROWSER_BIN`. */
export function standInChrome(pages: Record<string, StandInPage>) {
  const file = scratchFile('-browser')
  const start = `#!${process.execPath} --no-env-file\nconst pages = ${JSON.stringify(pages)}\n`
  writeFileSync(file, start + program, { mode: 0o755 })
  return file
}
