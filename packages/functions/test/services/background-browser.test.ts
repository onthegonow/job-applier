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
const pages: Record<string, (cookie?: string) => ReturnType<typeof html>> = {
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
      <button type=button onclick="alert(1);document.title='pressed'">More</button>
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
      const page = pages[request.url!]?.(request.headers.cookie)
      response.writeHead(page?.status ?? 404, page?.headers).end(page?.body)
    },
  )
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  const { port } = server.address() as AddressInfo
  const db = await freshDatabase()
  const make = () =>
    new BackgroundBrowser(db, [
      '--headless=new',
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

void test('the background browser keeps its rules', (t) => rules(t, standIn))
void test('a real background browser works on local pages', { skip }, (t) => rules(t, realBrowser))

async function rules(t: TestContext, setup: typeof standIn | typeof realBrowser) {
  const real = setup === realBrowser
  const { db, make, stop } = await setup(t)
  let browser = make()
  t.after(async () => {
    await browser.stop()
    stop()
    await db.destroy()
  })
  // This name exists nowhere. If it opens, no other name can lead to a real site either.
  assert.match((await browser.open(anywhere('guard'), 'https://fixture.invalid/')).text, /Local/)
  await browser.close('guard')

  await t.test('a sign-in lasts across restarts, and its end is noticed', async () => {
    await browser.choose('background')
    await browser.check()
    assert.equal((await browser.state()).linkedin, 'signed_out')
    const leave = anywhere('setup')
    await browser.open(leave, 'https://www.linkedin.com/test-sign-in')
    await browser.stop()
    browser = make()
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
    await browser.close('setup')
  })

  await t.test(
    'a form takes one value for each field and one file, and stays open',
    { skip: !real },
    async () => {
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
      const more = refOf(text, 'More')
      const after = await browser.click(leave, more, (await browser.describe(leave, more))!)
      assert.equal(after.title, 'pressed')
      // Another task finds the same page, with what was typed.
      await browser.close('form')
      const again = await browser.open(anywhere('later', true), url)
      assert.match(again.text, /First name" \(filled/)
      assert.deepEqual(sent, [])
    },
  )

  await t.test(
    'a text counts as entered only when the box holds every line of it',
    { skip: !real },
    async () => {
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
  )

  await t.test('a LinkedIn page is read once its bar is there', { skip: !real }, async () => {
    const { text } = await browser.open(
      anywhere('late'),
      'https://www.linkedin.com/in/synthetic-late/',
    )
    assert.match(text, /My Network[^]*Pat Example/)
    await browser.close('late')
  })

  await t.test('an open menu comes first, wherever it is drawn', { skip: !real }, async () => {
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
  })

  await t.test('a page cannot open a window of its own', async () => {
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
  })

  await t.test(
    'the text under a heading is whole and holds nothing else',
    { skip: !real },
    async () => {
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
  )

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

  await t.test('a reading task cannot type, send, follow or reach the app itself', async () => {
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
