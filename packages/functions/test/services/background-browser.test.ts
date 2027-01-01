import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:https'
import type { AddressInfo } from 'node:net'
import type { Kysely } from 'kysely'
import { z } from 'zod'
import type { DB } from '#job-db/schema.gen.js'
import {
  BackgroundBrowser,
  browserChoice,
  type Leave,
} from '../../src/services/background-browser.js'
import type { BrowserConnection } from '../../src/services/browser-connection.js'
import { pictureHost } from '../../src/services/browser-page-script.js'
import { browseForMain } from '../../src/job-applier/browser-steps.js'
import { useBrowser } from '../../src/job-applier/use-browser.js'
import { localSheetStore } from '../../src/job-applier/local-sheet-store.js'
import { installedBrowser } from '../../src/providers/detect.js'
import { setProviderForTests } from '../../src/providers/registry.js'
import { fakeProvider } from '../providers/fake-provider.js'
import type { TaskRequest } from '../../src/providers/contract.js'
import { setEnv } from '../lib/fixtures/set-env.js'
import { standInChrome, type StandInPage } from '../lib/fixtures/stand-in-chrome.js'
import { freshDatabase, scratchFile } from '../lib/fixtures/synthetic.js'

// Each case runs on a stand-in. With JOB_APPLIER_REAL_BROWSER set (`bun run test:browser`, and in
// the Mac build on GitHub) all of them, and the form, run on the browser of this Mac too, headless
// and in an empty folder. Every name leads to this server, so the browser cannot reach a real site.
const key = scratchFile('.key')
const cert = scratchFile('.pem')
const skip = process.env.JOB_APPLIER_REAL_BROWSER
  ? thisMacHasOne()
  : 'Starts a real browser: bun run test:browser'
function thisMacHasOne() {
  delete process.env.JOB_APPLIER_BROWSER_BIN
  return installedBrowser() ? false : 'No supported browser is installed.'
}
const sent: string[] = []
const html = (body: string, headers = {}) => ({
  status: 200,
  headers: { 'content-type': 'text/html; charset=utf-8', ...headers },
  body: '<!doctype html><title>Fixture</title>' + body,
})
const bar = '<nav><a href="/mynetwork/">My Network</a></nav>'
/** A made-up picture. What follows its end tells one from another. */
const picture = (name: string) =>
  Buffer.concat([
    Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
      'base64',
    ),
    Buffer.from(name),
  ])
const portraits = '/dms/image/v2/'
const asked: string[] = []
const face = (
  name: string,
  alt: string,
  size: number,
  kind = 'profile-displayphoto-shrink_200_200',
) =>
  `<img src="https://${pictureHost}${portraits}${name}/${kind}/0/1?e=1&amp;t=x" alt="${alt}" width=${size} height=${size}>`
const link = (slug: string, inside: string) =>
  `<a href="https://www.linkedin.com/in/${slug}/?trk=x">${inside}</a>`
const pages: Record<string, (cookie?: string) => ReturnType<typeof html>> = {
  // Everybody here is made up. The account's own picture, a shared contact, a company, an empty
  // portrait and a recommended person are all beside the one that counts.
  '/in/alex-sample/': () =>
    html(`<title>(3) Alex Sample | LinkedIn</title><script>document.title = '(3) Alex Sample | LinkedIn'</script>
      <header>${bar}${face('me', 'Robin Owner', 120)}</header><main>
      <section><button aria-label="View Alex Sample’s photo">${face('alex', '', 160)}</button>
      <h1>Alex Sample</h1>${face('company', 'Fixture Works', 120, 'company-logo_100_100')}
      <a href="/search/results/people/?x">${face('drew', 'Drew Example', 48)} Drew Example is a shared contact</a></section>
      <section><h2>People also viewed</h2>${link('kim-other', face('kim', 'Kim Other', 120) + 'Kim Other')}</section></main>`),
  // As LinkedIn builds it today: no heading, no section, and links that lead nowhere.
  '/in/synthetic-ann/': () =>
    html(`<script>document.title = 'Ann Example | LinkedIn'</script>${bar}
      <div><a href="/" aria-label="Ann Example"><p>Ann Example</p></a><button>More</button></div>
      <main><div><div><div><button aria-label="Cover photo"></button><a href="/" aria-label="Profile photo"><figure>${face('ann', '', 152)}</figure></a></div>
      <div><a href="/" aria-label="Manage notifications about Ann Example"></a>
      <a href="/" aria-haspopup=dialog aria-expanded=false><p>Ann Example</p></a><p>· 2nd</p>
      <a href="/search/results/people/?x">${face('drew', '', 24)} Drew Example is a shared contact</a></div></div>
      <div><p>People you may know</p>${link('kim-other', face('kim', '', 120) + '<p>Kim Other</p>')}</div></div></main>`),
  '/in/no-photo/': () =>
    html(`<script>document.title = 'Sam Blank | LinkedIn'</script>${bar}<main><section><h1>Sam Blank</h1>
      <img alt="Sam Blank" width=160 height=160 src="https://${pictureHost}/aero/ghost">
      ${face('me', 'Robin Owner', 160)}</section></main>`),
  '/search/results/people/': () =>
    html(`<header>${bar}${link('robin-owner', face('me', 'Robin Owner', 48))}</header><main><ul>
      <li>${link('Drew-Example', face('drew', 'Drew Example', 56))} ${link('drew-example', 'Drew Example')}
        ${face('kim', 'Kim Other', 40)} Kim Other is a shared contact</li>
      <li>${link('li-unseen', '<span>LU</span>')} ${link('li-unseen', 'Li Unseen')}</li>
      <li><div>${face('noor', 'Noor Invented', 56)}</div><div>${link('noor-invented', 'Noor Invented')}</div></li>
      <li><div><a href="https://www.linkedin.com/in/synthetic-wide/">${face('wide', '', 56)}<p>Wide Example • 1st</p>
        ${face('kim', '', 24)}<p>Kim Other is a shared contact</p></a></div></li>
      <li><a href="/">${face('una', 'View Una Example’s profile', 56)}</a> ${link('synthetic-una', '<p>Una Example</p>• 1st')}</li>
      <li>${face('two', 'Pat Double', 56)} ${link('pat-double', 'Pat Double')} ${link('kim-other', 'Kim Other')}</li>
      </ul></main>`),
  '/': () => html('<h1>Local fixture</h1>'),
  '/login': (cookie) =>
    cookie?.includes('session=1')
      ? { ...html('', { location: '/feed/' }), status: 302 }
      : html('<h1>Sign in</h1><input type=password aria-label=Password>'),
  '/test-sign-in': () =>
    html(bar + 'Welcome', {
      'set-cookie': 'session=1; Path=/; Max-Age=9999; Secure; HttpOnly',
    }),
  '/test-sign-out': () =>
    html(bar + 'Bye', { 'set-cookie': 'session=; Path=/; Max-Age=0; Secure' }),
  '/feed/': (cookie) =>
    cookie?.includes('session=1')
      ? { ...html('', { location: '/feed/foryou/' }), status: 302 }
      : { ...html('', { location: '/login' }), status: 302 },
  '/feed/foryou/': () => html(bar + '<h1>Feed</h1>'),
  '/checkpoint/challenge/': () => html('<h1>Quick check</h1>'),
  '/in/synthetic-late/': () =>
    html(`<h1>Pat Example</h1><script>setTimeout(() => {
      document.body.insertAdjacentHTML('afterbegin', '<nav><a href="/mynetwork/">My Network</a></nav>')
    }, 1500)</script>`),
  // The menu is drawn late, at the very end of a long page, and once in a shadow root.
  '/in/synthetic-menu/': () =>
    html(`${bar}<h1>Pat Example</h1><button aria-label="More actions" onclick="opens(document.body)">…</button>
      <div tabindex=0></div><div tabindex=0></div>
      <button aria-haspopup=menu aria-label=Shadow onclick="opens(host.shadowRoot)">…</button><div id=host></div>
      <button aria-expanded=false>Connect</button><main>${'<p>About this made-up person</p>'.repeat(1500)}</main>
      <script>host.attachShadow({ mode: 'open' })
      const opens = (root) => setTimeout(() => {
        for (const old of document.querySelectorAll('.menu')) old.remove()
        const box = document.createElement('div')
        box.className = 'menu'
        box.innerHTML = '<div tabindex=0></div><div role=menuitem tabindex=-1 aria-label="Invite Pat Example to connect">Connect</div><div role=menuitem>Follow</div><div tabindex=0></div>'
        root.append(box)
      }, 900)</script>`),
  '/form': () =>
    html(`<form action=/sent method=post>
      <label>First name <input required></label>
      <label>Letter <textarea></textarea></label>
      <label>Country <select><option value="">Choose<option value=de>Germany</select></label>
      <div><label for=city>City</label><span id=chosen></span><input id=city role=combobox>
        <div role=listbox><div role=option onclick="chosen.textContent='Bern';city.value=''">Bern</div></div></div>
      <label><input type=checkbox> I agree</label>
      <label>Résumé <input type=file style="display:none"></label>
      <button>Submit application</button><button type=button>Next</button>
      <button type=button onclick="alert(1);document.title='pressed'">Ask</button>
      <a href=/other>Elsewhere</a></form>`),
  '/listing': () =>
    html(`<h1>Lead</h1><a href=/ target=_blank>Company page</a>
      <button onclick="window.open('/form')">Open a window</button><button>Follow</button>
      <button>Send message</button><main tabindex=0>The description</main>`),
  '/job': () =>
    html(`<h2>Assess your fit</h2><p>Not this</p><div><h2>About the job</h2></div>
      <div><p>One &amp; <b>two</b></p><ul><li>Three</li></ul>
      <p id=rest hidden>Four</p><button onclick="rest.hidden=false;this.remove()">… more</button></div>
      <section><h2>About the company</h2><p>Not this either</p><button>… more</button></section>`),
  '/editors': () =>
    html(`<script>onbeforeunload = (e) => e.preventDefault()</script>
      <textarea aria-label=plain></textarea>
      <div role=textbox aria-label=paragraphs contenteditable><p><br></p></div>
      <div role=textbox aria-label=blocks contenteditable><div><br></div></div>
      <div role=textbox aria-label=bare contenteditable></div>
      <div role=textbox aria-label=kept contenteditable style="white-space:pre-wrap"><p><br></p></div>
      <div role=textbox aria-label=breaks contenteditable><p>A<br><br>b</p></div>
      <div role=textbox aria-label=spaced contenteditable>
        <p>A</p>
        <p><br></p>
        <p>b<br></p>
      </div>
      <div role=textbox aria-label=missing contenteditable><p>A</p><p>b</p></div>
      <div role=textbox aria-label=doubled contenteditable><p>A</p><p><br></p><p><br></p><p>b</p></div>`),
  '/sent': () => (sent.push('form'), html('Sent')),
}
/** The same pages, as far as the stand-in needs them. */
const canned: Record<string, StandInPage> = {
  '/': { text: 'Local fixture' },
  '/login': { onward: '/feed/' },
  '/test-sign-in': { signs: 'in' },
  '/test-sign-out': { signs: 'out' },
  '/feed/': { otherwise: '/login', onward: '/feed/foryou/' },
  '/feed/foryou/': {},
  '/checkpoint/challenge/': {},
  '/form': {},
  '/listing': {
    controls: [
      { name: 'Company page', href: '/', newTab: true },
      { name: 'Open a window', opens: '/form' },
      { name: 'Follow' },
      { name: 'Send message' },
      { name: 'The description' },
    ],
  },
}

async function standIn(t: TestContext) {
  setEnv(t, { JOB_APPLIER_BROWSER_BIN: standInChrome(canned) })
  const db = await freshDatabase()
  return { db, make: () => new BackgroundBrowser(db), stop: () => {} }
}

async function realBrowser() {
  execFileSync(
    'openssl',
    [
      ...['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-subj', '/CN=fixture'],
      ...['-keyout', key, '-out', cert],
    ],
    { stdio: 'ignore' },
  )
  const server = createServer(
    { key: readFileSync(key), cert: readFileSync(cert) },
    (request, response) => {
      if (request.url!.startsWith(portraits)) {
        const name = request.url!.split('/')[4]
        asked.push(name)
        response.writeHead(200, { 'content-type': 'image/png' })
        // One is as large as a photo of 800 pixels can be.
        response.end(Buffer.concat([picture(name), Buffer.alloc(name === 'ann' ? 1_500_000 : 0)]))
        return
      }
      const page = pages[request.url!.split('?')[0]]?.(request.headers.cookie)
      response.writeHead(page?.status ?? 404, page?.headers).end(page?.body)
    },
  )
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  const { port } = server.address() as AddressInfo
  const db = await freshDatabase()
  const make = () =>
    new BackgroundBrowser(db, [
      '--headless=new',
      // A made-up home folder has no keychain, and macOS would ask the person at this Mac for one.
      // Only this test may say so: with it, the app's own browser could not read its sign-in.
      '--use-mock-keychain',
      '--ignore-certificate-errors',
      `--host-resolver-rules=MAP * 127.0.0.1:${port}`,
    ])
  return {
    db,
    make,
    stop: () => server.closeAllConnections() ?? server.close(),
  }
}
const anywhere = (tab: string, keep = false): Leave => ({
  tab,
  keep,
  goes: () => true,
})
const refOf = (text: string, name: string) => {
  const line = text.split('\n').find((each) => each.includes(JSON.stringify(name)))
  assert.ok(line, name + ' in ' + text)
  return Number(/\[(\d+)\]/.exec(line)![1])
}
const needs = (reason: string) => ({ message: reason })
const run = (db: Kysely<DB>, id: string, status: string) =>
  db
    .insertInto('workflowRuns')
    .values({
      workflowRunId: id,
      workflow: 'x',
      status,
      input: '{}',
      wire: '{}',
    } as never)
    .execute()

type During = <T>(what: string, work: () => Promise<T>) => Promise<T>
/**
 * A test that runs out of time says only that. Shortly before, this names the cases and the calls
 * to the browser that are still open, and since when.
 */
function watched(t: TestContext) {
  const open = new Map<symbol, { what: string; since: number }>()
  const during: During = async (what, work) => {
    const id = Symbol()
    open.set(id, { what, since: performance.now() })
    return work().finally(() => open.delete(id))
  }
  const late = setTimeout(() => {
    const lines = [...open.values()].map(
      ({ what, since }) => `  ${((performance.now() - since) / 1000).toFixed(1)}s  ${what}`,
    )
    console.error(['Still open after 25 seconds:', ...lines].join('\n'))
  }, 25_000)
  t.after(() => clearTimeout(late))
  /** Each call to this browser, and each call it makes to the program. */
  const watch = (browser: BackgroundBrowser) => {
    const inner = browser as unknown as { startProgram: () => Promise<BrowserConnection> }
    const start = inner.startProgram.bind(browser)
    inner.startProgram = async () => {
      const connection = await during('starts the browser', start)
      const { send } = connection
      connection.send = (method, params, session) =>
        during(`${session?.slice(0, 4) ?? 'browser'} ${method} ${summary(params)}`, () =>
          send(method, params, session),
        )
      return connection
    }
    return browser
  }
  return { during, watch }
}
/** Enough to tell which page and which wait it is. */
const summary = (params: object = {}) => JSON.stringify(params).slice(0, 100)

type Cases = Record<string, () => Promise<void>>
/** Most of a case is waiting for a page to be still, so they wait together. Each reports by itself. */
async function atOnce(t: TestContext, cases: Cases, during: During) {
  const started = Object.entries(cases).map(([name, work]) => ({ name, done: during(name, work) }))
  await Promise.allSettled(started.map(({ done }) => done))
  // Bun runs subtests one after another, so these only report.
  for (const { name, done } of started) await t.test(name, () => done)
}

void test('the background browser keeps its rules', (t) => rules(t, standIn))
void test('a real background browser works on local pages', { skip }, (t) => rules(t, realBrowser))

async function rules(t: TestContext, setup: typeof standIn | typeof realBrowser) {
  const real = setup === realBrowser
  const { during, watch } = watched(t)
  const { db, make, stop } = await setup(t)
  let browser = watch(make())
  t.after(async () => {
    await browser.stop()
    stop()
    await db.destroy()
  })
  // This name exists nowhere. If it opens, no other name can lead to a real site either.
  assert.match((await browser.open(anywhere('guard'), 'https://fixture.invalid/')).text, /Local/)
  await browser.close('guard')

  await t.test('a sign-in lasts across restarts', async () => {
    await browser.choose('background')
    await browser.check()
    assert.equal((await browser.state()).linkedin, 'signed_out')
    await browser.open(anywhere('setup'), 'https://www.linkedin.com/test-sign-in')
    await browser.stop()
    browser = watch(make())
    await browser.check()
    assert.equal((await browser.state()).linkedin, 'signed_in')
    // The sign-in window closes by itself on any tab of the feed.
    await db.updateTable('jobApplierBackgroundBrowser').set({ linkedin: null }).execute()
    await browser.signIn()
    let state = await browser.state()
    for (let i = 0; state.signingIn && i < 50; i++) {
      await new Promise((next) => setTimeout(next, 100))
      state = await browser.state()
    }
    assert.equal(state.signingIn, false)
    assert.equal(state.linkedin, 'signed_in')
  })

  // Each of these has a tab of its own, which stays open because its run goes on.
  const runs = ['ended', 'form', 'editors', 'late', 'menu', 'photos', 'windows', 'section']
  for (const id of runs) await run(db, id, 'running')
  const everywhere: Cases = {
    'the end of a sign-in is noticed, and nothing goes around a check': async () => {
      const leave = anywhere('ended')
      await browser.open(leave, 'https://www.linkedin.com/test-sign-out')
      // Any task that lands on the sign-in page stops and records it, as one end of one sign-in.
      const feed = 'https://www.linkedin.com/feed/'
      await assert.rejects(browser.open(leave, feed), needs('signIn'))
      const { linkedin, expiredAt } = await browserChoice(db)
      assert.equal(linkedin, 'signed_out')
      await assert.rejects(browser.open(leave, feed), needs('signIn'))
      assert.equal((await browserChoice(db)).expiredAt, expiredAt)
      // LinkedIn's own check is no sign-in page. Nothing may go around it.
      const check = new URL('/checkpoint/challenge/', feed).href
      await assert.rejects(browser.open(leave, check), needs('review'))
      assert.equal((await browserChoice(db)).linkedin, 'check')
      await browser.close('ended')
    },
    'a page cannot open a window of its own': async () => {
      const leave = anywhere('windows')
      const url = 'https://jobs.example.org/listing'
      for (const [name, lands] of [
        ['Company page', '/'],
        ['Open a window', '/form'],
      ]) {
        const ref = refOf((await browser.open(leave, url)).text, name)
        const page = await browser.click(leave, ref, (await browser.describe(leave, ref))!)
        assert.equal(new URL(page.url).pathname, lands)
      }
      await browser.close('windows')
    },
    'a reading task cannot type, send, follow or reach the app itself': async () => {
      const services = {
        kysely: db,
        catalogSheets: localSheetStore(db),
        backgroundBrowser: browser,
      }
      const call = (name: string, input: object) =>
        browseForMain(services, { name, input }) as Promise<Record<string, unknown>>
      assert.deepEqual(await call('browser_open', { url: 'http://127.0.0.1:7104/' }), {
        stop: true,
        blocked: 'tab',
      })
      const page = await call('browser_open', {
        url: 'https://jobs.example.org/listing',
      })
      for (const name of ['Follow', 'Send message'])
        assert.ok(
          (
            await call('browser_click', {
              ref: refOf(String(page.text), name),
            })
          ).refused,
        )
      assert.deepEqual(await call('browser_set', { ref: 1, value: 'x' }), {
        stop: true,
        blocked: 'review',
      })
      const ref = refOf(String(page.text), 'The description')
      assert.match(String((await call('browser_field', { ref })).value), /The description/)
    },
  }
  const onRealPages: Cases = {
    'a form takes one value for each field and one file, and stays open': async () => {
      const leave = anywhere('form', true)
      const url = 'https://jobs.example.org/form'
      const { text } = await browser.open(leave, url)
      const name = refOf(text, 'First name')
      assert.equal((await browser.set(leave, name, 'Zoé')).field?.value, 'Zoé')
      assert.equal((await browser.set(leave, name, 'Other')).refused, 'filled')
      const letter = 'It’s one,\n\nand I’d like two.\n\nThree. '
      const written = await browser.set(leave, refOf(text, 'Letter'), letter)
      assert.equal(written.field?.value, letter)
      assert.equal((await browser.set(leave, refOf(text, 'Country'), 'Germany')).field?.value, 'de')
      // A list with a search field shows its choice beside the field, which is empty again.
      const city = refOf(text, 'City')
      assert.equal((await browser.set(leave, city, 'Bern')).field?.shown, '')
      const bern = refOf(text, 'Bern')
      await browser.click(leave, bern, (await browser.describe(leave, bern))!)
      const { value, shown } = (await browser.field(leave, city))!
      assert.deepEqual([value, shown], ['', 'Bern'])
      assert.equal((await browser.set(leave, refOf(text, 'I agree'), 'on')).field?.checked, true)
      const file = scratchFile('.pdf')
      writeFileSync(file, 'x')
      const upload = refOf(text, 'Résumé')
      assert.equal((await browser.attach(leave, upload, file, 'one')).field?.files?.length, 1)
      assert.equal((await browser.attach(leave, upload, file, 'one')).refused, 'filled')
      // A page's message box is answered, so it cannot hold the page.
      const ask = refOf(text, 'Ask')
      const after = await browser.click(leave, ask, (await browser.describe(leave, ask))!)
      assert.equal(after.title, 'pressed')
      // Another task finds the same page, with what was typed.
      await browser.close('form')
      const again = await browser.open(anywhere('later', true), url)
      assert.match(again.text, /First name" \(filled/)
      assert.deepEqual(sent, [])
    },
    'a text counts as entered only when the box holds every line of it': async () => {
      const leave = anywhere('editors')
      const url = 'https://jobs.example.org/editors'
      const letter = 'It’s one,\n\nand I’d  like two.\nThree.\n\n\nFour. '
      const { text } = await browser.open(leave, url)
      for (const name of ['plain', 'paragraphs', 'blocks', 'bare', 'kept']) {
        const ref = refOf(text, name)
        assert.deepEqual(await browser.enter(leave, ref, letter), { exact: true }, name)
        assert.equal((await browser.field(leave, ref))?.value, letter, name)
        assert.equal(await browser.stillEntered(leave), true)
        // Nothing is ever added to a text that is there.
        assert.deepEqual(await browser.enter(leave, ref, 'Other'), { refused: 'filled' }, name)
        assert.equal(await browser.stillEntered(leave), false)
      }
      for (const [name, value] of [
        ['breaks', 'A\n\nb'],
        ['spaced', 'A\n\nb'],
        ['missing', 'A\nb'],
        ['doubled', 'A\n\n\nb'],
      ])
        assert.equal((await browser.field(leave, refOf(text, name)))?.value, value, name)
      assert.ok((await browser.enter(leave, refOf(text, 'missing'), 'A\n\nb')).refused)
      assert.ok((await browser.enter(leave, refOf(text, 'doubled'), 'A\n\nb')).refused)
      // The next attempt loads the page anew and finds its box empty.
      const again = await browser.open(leave, url)
      assert.match(again.text, /"paragraphs" \(blank/)
      assert.equal(await browser.stillEntered(leave), false)
      await browser.close('editors')
    },
    'a LinkedIn page is read once its bar is there': async () => {
      const { text } = await browser.open(
        anywhere('late'),
        'https://www.linkedin.com/in/synthetic-late/',
      )
      assert.match(text, /My Network[^]*Pat Example/)
      await browser.close('late')
    },
    'an open menu comes first, wherever it is drawn': async () => {
      const leave = anywhere('menu')
      const page = await browser.open(leave, 'https://www.linkedin.com/in/synthetic-menu/')
      assert.doesNotMatch(page.text, /item ""|on top of the page/)
      for (const name of ['More actions', 'Shadow']) {
        const ref = refOf(page.text, name)
        const control = (await browser.describe(leave, ref))!
        assert.equal(control.menu, true)
        const { text, next } = await browser.click(leave, ref, control)
        assert.match(
          text,
          /^\(open on top of the page\)\n\[\d+\] menuitem "Invite Pat Example to connect"\n\[\d+\] menuitem "Follow"\n\(the page behind it\)\n/,
        )
        assert.equal(text.match(/Invite Pat/g)?.length, 1)
        assert.ok(next)
      }
      assert.equal((await browser.describe(leave, refOf(page.text, 'Connect')))!.menu, false)
      await browser.close('menu')
    },
    'only a portrait that certainly belongs to a person is taken, from what the page loaded':
      async () => {
        const leave = { ...anywhere('photos'), portraits: true }
        const at = 'https://www.linkedin.com/'
        const notes: string[] = []
        const taken = async (path: string) => {
          asked.length = 0
          await browser.open(leave, at + path)
          const before = [...asked].sort()
          const { found, note } = await browser.portraits(leave)
          notes.push(note)
          assert.deepEqual([...asked].sort(), before, 'It asked the site for something')
          const large = found.some(({ bytes }) => bytes!.length > 1_500_000)
          assert.equal(large, path === 'in/synthetic-ann/')
          return found.map(({ profile, bytes }) => [
            profile,
            bytes!.subarray(70).toString().replaceAll('\0', ''),
          ])
        }
        const of = (slug: string, name: string) => [`${at}in/${slug}/`, name]
        assert.deepEqual(await taken('in/alex-sample/'), [of('alex-sample', 'alex')])
        // The second time the browser has the picture already.
        for (let visit = 0; visit < 2; visit++)
          assert.deepEqual(await taken('in/synthetic-ann/'), [of('synthetic-ann', 'ann')])
        assert.deepEqual(await taken('in/no-photo/'), [])
        // The log says why, and names nobody.
        assert.match(
          notes.at(-1)!,
          /^profile: 1 pictures; 1 another label; \(another label\) img\[src alt\]<section\[\] no link /,
        )
        assert.deepEqual(await taken('search/results/people/?network=x'), [
          of('drew-example', 'drew'),
          of('noor-invented', 'noor'),
          of('synthetic-wide', 'wide'),
          of('synthetic-una', 'una'),
        ])
        assert.deepEqual(await taken('feed/foryou/'), [])
        assert.doesNotMatch(
          notes.join(),
          /Ann|Alex|Kim|Drew|Robin|Sam|Una|sample|synthetic|ghost|\?/,
        )
        await browser.close('photos')
      },
    'the text under a heading is whole and holds nothing else': async () => {
      const leave = anywhere('section')
      await browser.open(leave, 'https://jobs.example.org/job')
      const folded = await browser.section(leave, 'About the job')
      assert.equal(folded?.body.replace(/\s+/g, ' '), 'One & two Three')
      await browser.click(leave, folded!.more!, (await browser.describe(leave, folded!.more!))!)
      const { html, body, more } = (await browser.section(leave, 'About the job'))!
      assert.equal(body.replace(/\s+/g, ' '), 'One & two Three Four')
      assert.match(html, /<b>two<\/b>/)
      assert.equal(more, null)
      assert.equal(await browser.section(leave, 'Elsewhere'), null)
      await browser.close('section')
    },
  }
  await atOnce(t, real ? { ...onRealPages, ...everywhere } : everywhere, during)

  await t.test('a run that is over loses its tab, and a waiting one keeps it', async () => {
    const url = 'https://jobs.example.org/listing'
    await run(db, 'over', 'completed')
    await run(db, 'waits', 'suspended')
    await browser.open(anywhere('over'), url)
    await browser.open(anywhere('waits'), url)
    await browser.open(anywhere('next'), url)
    await assert.rejects(browser.read(anywhere('over')), needs('tab'))
    await browser.read(anywhere('waits'))
  })
}

void test('the choice decides which browser gets a task', async (t) => {
  const db = await freshDatabase()
  t.after(() => db.destroy())
  const browser = new BackgroundBrowser(db)
  const services = {
    kysely: db,
    catalogSheets: localSheetStore(db),
    backgroundBrowser: browser,
  }
  const provider = fakeProvider(Array(9).fill({ answer: '{}' }))
  setProviderForTests(provider)
  t.after(() => setProviderForTests(null))
  const asked = async (linkedin = true) => {
    const taskId = `task-${provider.calls.length}`
    const request = { capability: 'browser.read', taskId, runId: 'run', prompt: 'Read it' }
    const more = { schema: z.object({}), effort: 'medium', tools: [], deadlineMs: 1000, linkedin }
    const { browser: used } = await useBrowser(services, {
      ...request,
      ...more,
    } as unknown as TaskRequest<unknown>)
    const { steps, browser: given } = provider.calls.at(-1)!
    assert.equal(given!.use, used)
    assert.equal(steps?.handler, used === 'background' ? 'browser' : undefined)
    return { used, steps, taskId, moves: given!.again !== null }
  }
  // Nobody chose yet, or the person chose their own: that one gets it, and no other ever does.
  assert.deepEqual([(await asked()).used, (await asked()).moves], ['person', false])
  await browser.choose('person')
  assert.deepEqual([(await asked()).used, (await asked()).moves], ['person', false])
  await browser.choose('background')
  const { used, steps, taskId, moves } = await asked()
  assert.deepEqual([used, moves], ['background', true])
  assert.deepEqual(steps?.context, { task: taskId, run: 'run', kind: 'read', inner: null })
  assert.ok(!steps?.tools.some(({ name }) => /set|attach/.test(name)))
  // Only LinkedIn's work goes around a sign-in that is over. A check stays where it is.
  await browser.record('signed_out')
  assert.deepEqual([(await asked()).used, (await asked(false)).used], ['person', 'background'])
  await browser.record('check')
  assert.equal((await asked()).used, 'background')
  // Without a browser to start, everything moves.
  setEnv(t, { JOB_APPLIER_BROWSER_BIN: '/nowhere/browser' })
  assert.equal(await browser.starts(), false)
  assert.equal((await asked(false)).used, 'person')
})
