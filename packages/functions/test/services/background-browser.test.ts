import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:https'
import type { AddressInfo } from 'node:net'
import type { Kysely } from 'kysely'
import type { DB } from '#job-db/schema.gen.js'
import {
  BackgroundBrowser,
  browserChoice,
  type Leave,
} from '../../src/services/background-browser.js'
import { browseForMain, inChosenBrowser } from '../../src/job-applier/browser-steps.js'
import { localSheetStore } from '../../src/job-applier/local-sheet-store.js'
import { installedBrowser } from '../../src/providers/detect.js'
import type { TaskRequest } from '../../src/providers/contract.js'
import { freshDatabase, scratchFile } from '../lib/fixtures/synthetic.js'

// This file tests with the browser on this Mac, headless and in an empty folder.
delete process.env.JOB_APPLIER_BROWSER_BIN
// Every name leads to this server, so the browser cannot reach a real site.
const key = scratchFile('.key')
const cert = scratchFile('.pem')
const skip = installedBrowser() ? false : 'No supported browser is installed.'
const sent: string[] = []
const html = (body: string, headers = {}) => ({
  status: 200,
  headers: { 'content-type': 'text/html; charset=utf-8', ...headers },
  body: '<!doctype html><title>Fixture</title>' + body,
})
const pages: Record<string, (cookie?: string) => ReturnType<typeof html>> = {
  '/': () => html('<h1>Local fixture</h1>'),
  '/login': () => html('<h1>Sign in</h1><input type=password aria-label=Password>'),
  '/test-sign-in': () =>
    html('Welcome', {
      'set-cookie': 'session=1; Path=/; Max-Age=9999; Secure; HttpOnly',
    }),
  '/test-sign-out': () => html('Bye', { 'set-cookie': 'session=; Path=/; Max-Age=0; Secure' }),
  '/feed/': (cookie) =>
    cookie?.includes('session=1')
      ? html('<h1>Feed</h1>')
      : { ...html('', { location: '/login' }), status: 302 },
  '/form': () =>
    html(`<form action=/sent method=post>
      <label>First name <input required></label>
      <label>Letter <textarea></textarea></label>
      <label>Country <select><option value="">Choose<option value=de>Germany</select></label>
      <label><input type=checkbox> I agree</label>
      <label>Résumé <input type=file style="display:none"></label>
      <button>Submit application</button><button type=button>Next</button>
      <button type=button onclick="alert(1);document.title='pressed'">More</button>
      <a href=/other>Elsewhere</a></form>`),
  '/listing': () =>
    html(`<h1>Lead</h1><a href=/ target=_blank>Company page</a>
      <button onclick="window.open('/form')">Open a window</button><button>Follow</button>
      <button>Send message</button><main tabindex=0>The description</main>`),
  '/sent': () => (sent.push('form'), html('Sent')),
}

async function setup() {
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

void test('the background browser works on local pages', { skip }, async (t) => {
  const { db, make, stop } = await setup()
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
    await browser.open(leave, 'https://www.linkedin.com/test-sign-out')
    // Any task that lands on the sign-in page stops and records it.
    await assert.rejects(browser.open(leave, 'https://www.linkedin.com/feed/'), needs('review'))
    assert.equal((await browserChoice(db)).linkedin, 'signed_out')
    await browser.close('setup')
  })

  await t.test('a form takes one value for each field and one file, and stays open', async () => {
    const leave = anywhere('form', true)
    const url = 'https://jobs.example.org/form'
    const { text } = await browser.open(leave, url)
    const name = refOf(text, 'First name')
    assert.equal((await browser.set(leave, name, 'Zoé')).field?.value, 'Zoé')
    assert.equal((await browser.set(leave, name, 'Other')).refused, 'filled')
    const letter = 'One\n\nTwo'
    const written = await browser.set(leave, refOf(text, 'Letter'), letter)
    assert.equal(written.field?.value, letter)
    assert.equal((await browser.set(leave, refOf(text, 'Country'), 'Germany')).field?.value, 'de')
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
})

void test('the choice decides which browser gets a task', async (t) => {
  const db = await freshDatabase()
  t.after(() => db.destroy())
  const browser = new BackgroundBrowser(db)
  const services = {
    kysely: db,
    catalogSheets: localSheetStore(db),
    backgroundBrowser: browser,
  }
  const request = {
    capability: 'browser.read',
    taskId: 'task',
    runId: 'run',
    prompt: 'Read it',
  } as unknown as TaskRequest<unknown>
  // Nobody chose yet: everything stays as it was.
  assert.equal(await inChosenBrowser(services, request), request)
  await browser.choose('person')
  assert.equal(await inChosenBrowser(services, request), request)
  await browser.choose('background')
  const { steps } = await inChosenBrowser(services, request)
  assert.equal(steps?.handler, 'browser')
  assert.deepEqual(steps?.context, { run: 'run', kind: 'read', inner: null })
  assert.ok(!steps?.tools.some(({ name }) => /set|attach/.test(name)))
  const text = { ...request, capability: 'text' } as TaskRequest<unknown>
  assert.equal(await inChosenBrowser(services, text), text)
})
