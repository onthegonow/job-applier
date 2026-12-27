// The update server in this process: its real routes, functions, migrations and file store,
// on a database in memory and a temporary folder. Nothing listens and nothing leaves.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { fetch as route } from '#pikku/http'
import {
  InMemoryRateLimitService,
  LocalSecretService,
  LocalVariablesService,
} from '@pikku/core/services'
import { LocalContent } from '@pikku/core/services/local-content'
import { createLocalContentRequestHandler } from '@pikku/core/services/local-content-request-handler'
import { InMemoryWorkflowService } from '@pikku/core/services/in-memory-workflow'
import { getSingletonServices, pikkuState, setSingletonServices } from '@pikku/core/state'
import { createBunSqliteKysely } from '@pikku/kysely-bun-sqlite'
import { sql } from 'kysely'
import type { DB } from '#updates-db/schema.gen.js'
import { serverBucket, type Curl } from '../../../scripts/release/bucket.ts'
import type { SingletonServices } from '../src/application-types.js'
import { notSent } from '../src/functions/bug-report.function.js'
import { createSingletonServices } from '../src/services.js'
import '../.pikku/pikku-bootstrap.gen.js'

const origin = 'https://updates.test'
const token = 'synthetic-owner-token-'.repeat(2)
const folder = mkdtempSync(join(tmpdir(), 'job-applier-updates-'))
after(() => rmSync(folder, { recursive: true, force: true }))

const quiet = () => {}
const logger = { info: quiet, warn: quiet, error: quiet, debug: quiet, trace: quiet }
const variables = new LocalVariablesService({
  // Nothing listens there, and the test replaces the add-on's send.
  EMAIL_SEND_CREDENTIALS: JSON.stringify({ host: '127.0.0.1', port: 1 }),
  UPDATES_ORIGIN: origin,
  UPDATES_OWNER_TOKEN: token,
})
const kysely = createBunSqliteKysely<DB>({ filename: ':memory:' })
after(() => kysely.destroy())
const migrations = new URL('../db/sqlite/', import.meta.url)
for (const file of readdirSync(migrations).sort())
  for (const statement of readFileSync(new URL(file, migrations), 'utf8')
    .replace(/--.*$/gm, '')
    .split(';'))
    if (statement.trim()) await sql.raw(statement).execute(kysely)

const content = new LocalContent(
  {
    localFileUploadPath: folder,
    uploadUrlPrefix: '/upload',
    assetUrlPrefix: '/content',
    sizeLimit: '1mb',
  },
  logger as never,
  'synthetic signing key',
)
const files = createLocalContentRequestHandler({
  content: {
    localFileUploadPath: folder,
    uploadUrlPrefix: '/upload',
    assetUrlPrefix: '/content',
    sizeLimit: '1mb',
  },
  logger: logger as never,
  getVerifier: () => content,
})
setSingletonServices(
  await createSingletonServices(
    { port: 0, hostname: '127.0.0.1' } as never,
    {
      logger,
      kysely,
      content,
      variables,
      secrets: new LocalSecretService(variables),
      rateLimitService: new InMemoryRateLimitService(),
      workflowService: new InMemoryWorkflowService(),
    } as never,
  ),
)

/** A request as nginx hands it on: stored files first, then the routes. */
const send = async (request: Request) => (await files(request)) ?? route(request)
const ask = (path: string, code?: string, method = 'GET', body?: unknown) =>
  send(
    new Request(new URL(path, origin), {
      method,
      headers: {
        ...(code ? { Authorization: `Bearer ${code}` } : {}),
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  )
const owner = (path: string, body?: unknown) =>
  ask(`/v1/owner${path}`, token, body === undefined ? 'GET' : 'POST', body)

const archive = (version: string) => `synthetic archive ${version}`
const sha256 = (text: string) => createHash('sha256').update(text).digest('hex')
const details = (version: string, commit = 'a'.repeat(40)) => ({
  notes: `Notes for ${version}`,
  date: '2026-12-26T00:00:00Z',
  signature: `signature of ${version}`,
  sha256: sha256(archive(version)),
  commit,
})
async function upload(version: string, file: 'archive' | 'image', text: string) {
  const signed = await owner(`/releases/${version}/upload`, { file })
  if (signed.status !== 200) return signed.status
  const { uploadUrl } = (await signed.json()) as { uploadUrl: string }
  assert.equal(new URL(uploadUrl).origin, origin)
  return (await send(new Request(uploadUrl, { method: 'PUT', body: text }))).status
}
/** Stores a version and offers it to Early, as `bun run release:mac` does. */
async function release(version: string) {
  assert.equal(await upload(version, 'archive', archive(version)), 200)
  assert.equal(await upload(version, 'image', 'synthetic image'), 200)
  assert.equal((await owner(`/releases/${version}`, details(version))).status, 200)
  return (await owner('/channels/early', { version })).status
}
const offer = async (current = '1.0.0') => {
  const found = await ask(`/v1/updates/darwin/aarch64/${current}`)
  return found.status === 200 ? ((await found.json()) as { version: string }).version : found.status
}

void test('anyone may ask for an update, and nothing changes without the owner token', async () => {
  assert.equal((await ask('/health')).status, 200)
  assert.equal(await offer(), 204)
  assert.equal((await ask('/download')).status, 404)
  for (const wrong of [undefined, 'x'.repeat(44)]) {
    assert.equal((await ask('/v1/owner/channels/early', wrong)).status, 401)
    const moved = { version: '1.0.1' }
    assert.equal((await ask('/v1/owner/channels/early', wrong, 'POST', moved)).status, 401)
  }
})

void test('every copy is offered what Early has, forward only, in the form the updater reads', async () => {
  // Nothing is offered until both files have arrived whole.
  assert.equal((await owner('/releases/1.0.1', details('1.0.1'))).status, 422)
  assert.equal(await upload('1.0.1', 'archive', 'cut off'), 200)
  assert.equal(await upload('1.0.1', 'image', 'synthetic image'), 200)
  assert.equal((await owner('/releases/1.0.1', details('1.0.1'))).status, 422)
  assert.equal((await owner('/channels/early', { version: '1.0.1' })).status, 404)
  assert.equal(await offer(), 204)
  assert.equal(await release('1.0.1'), 200)

  const found = await ask('/v1/updates/darwin/aarch64/1.0.0')
  const body = (await found.json()) as Record<string, string>
  const { url, ...rest } = body
  assert.deepEqual(rest, {
    version: '1.0.1',
    notes: 'Notes for 1.0.1',
    pub_date: '2026-12-26T00:00:00Z',
    signature: 'signature of 1.0.1',
  })
  // The app refuses a download from any address but the one it asked.
  assert.equal(new URL(url!).origin, origin)
  const download = await send(new Request(url!))
  assert.equal(await download.text(), archive('1.0.1'))
  // Without the link's signature the file is not served.
  assert.equal((await send(new Request(url!.split('?')[0]!))).status, 403)
  const image = await ask('/download')
  assert.equal(image.status, 302)
  const link = new URL(image.headers.get('location')!, origin)
  assert.match(link.pathname, /Job-Applier-1\.0\.1\.dmg$/)
  assert.equal(await (await send(new Request(link))).text(), 'synthetic image')

  assert.equal((await owner('/channels/everyone', { version: '1.0.1' })).status, 200)
  for (const current of ['1.0.1', '1.1.0', '2.0.0']) assert.equal(await offer(current), 204)
  assert.equal((await ask('/v1/updates/darwin/aarch64/nonsense')).status, 422)
  assert.equal((await ask('/v1/updates/windows/x86_64/1.0.0')).status, 204)

  // A version that was offered is never replaced, and no channel goes back.
  assert.equal(await upload('1.0.1', 'archive', 'another archive'), 409)
  assert.equal((await owner('/releases/1.0.1', details('1.0.1'))).status, 409)
  assert.equal(await release('1.0.10'), 200)
  assert.equal(await release('1.0.2'), 409)
  assert.equal((await owner('/channels/early', { version: '1.0.10' })).status, 200)
  // Everyone may skip a version, and never passes Early.
  assert.equal(await upload('1.1.0', 'archive', archive('1.1.0')), 200)
  assert.equal(await upload('1.1.0', 'image', 'synthetic image'), 200)
  assert.equal((await owner('/releases/1.1.0', details('1.1.0'))).status, 200)
  assert.equal((await owner('/releases/1.1.0', details('1.1.0', 'b'.repeat(40)))).status, 409)
  assert.equal((await owner('/channels/everyone', { version: '1.1.0' })).status, 409)
  assert.equal((await owner('/channels/everyone', { version: '1.0.10' })).status, 200)
  assert.equal(await offer('1.0.1'), '1.0.10')
})

void test('the release scripts reach the server as the owner, and take no lost connection for “not there”', async () => {
  // curl's part, played by the server in this process.
  const answers = new Map<string, { status: number; stdout: string }>()
  const prepare = async (args: string[], config: string) => {
    const address = args.at(-1)!
    const method = args[args.indexOf('--request') + 1]!
    const data = args.indexOf('--data-binary')
    const sent = args.indexOf('--upload-file')
    const body =
      data !== -1 ? args[data + 1] : sent !== -1 ? readFileSync(args[sent + 1]!) : undefined
    const bearer = /Authorization: (Bearer [^"]+)/.exec(config)?.[1]
    const headers = {
      ...(bearer ? { Authorization: bearer } : {}),
      'Content-Type': 'application/json',
    }
    const answer = await send(new Request(address, { method, headers, body }))
    return { status: 0, stdout: `${await answer.text()}\n${answer.status}`, stderr: '' }
  }
  /** Runs what the scripts would send, one request at a time, and replays the answers. */
  async function scripted<T>(work: (bucket: ReturnType<typeof serverBucket>) => T): Promise<T> {
    for (;;) {
      let missing: Promise<void> | undefined
      const run: Curl = (args, config) => {
        const key = JSON.stringify([args, config])
        const known = answers.get(key)
        if (known) return { ...known, stderr: '' }
        missing = prepare(args, config).then((answer) => void answers.set(key, answer))
        throw new Error('not answered yet')
      }
      try {
        return work(serverBucket(origin, token, run))
      } catch (error) {
        if (!missing) throw error
        await missing
      }
    }
  }
  assert.equal(
    await scripted((bucket) => bucket.read('channels/everyone.json')),
    '{"version":"1.0.10"}',
  )
  assert.equal(await scripted((bucket) => bucket.read('releases/9.9.9/release.json')), null)
  const stored = await scripted((bucket) => bucket.read('releases/1.0.10/release.json'))
  assert.deepEqual(JSON.parse(stored!), { version: '1.0.10', ...details('1.0.10') })
  await assert.rejects(
    scripted((bucket) => bucket.write('channels/early.json', '{"version":"1.0.1"}')),
    /refused \(409\): early already has 1\.0\.10/,
  )
  assert.throws(() => serverBucket(origin, token).read('private/names.json'), /keeps nothing/)

  const answering = (status: number, stdout: string, stderr = '') =>
    serverBucket(origin, token, () => ({ status, stdout, stderr }))
  // A proxy's own 404, a refusal and a dead line are all trouble, never an empty server.
  assert.throws(() => answering(0, '<html>404</html>\n404').read('channels/early.json'), /refused/)
  assert.throws(() => answering(0, '{"message":"no"}\n401').read('channels/early.json'), /401/)
  assert.throws(
    () => answering(7, '', 'could not connect').read('channels/early.json'),
    /did not answer/,
  )
  // A file is only ever sent to the server itself.
  const elsewhere = answering(0, '{"uploadUrl":"https://elsewhere.test/upload/x"}\n200')
  assert.throws(() => elsewhere.upload('releases/1.2.0/app.dmg', 'none', 'x'), /another address/)
})

void test('a bug report is kept once, limited by sender, and mailed once when mail works', async (t) => {
  const report = (n: number) => ({
    id: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
    body: `synthetic report ${n}`,
  })
  const post = (n: number, from: string, body: object = report(n)) =>
    send(
      new Request(new URL('/v1/bug-reports', origin), {
        method: 'POST',
        // The proxy adds the last address. What stands before it is only the sender's claim.
        headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': `192.0.2.${n}, ${from}` },
        body: JSON.stringify(body),
      }),
    ).then(({ status }) => status)
  const kept = async () => {
    const { reports } = (await (await owner('/bug-reports')).json()) as {
      reports: { id: string; body: string; mail: string }[]
    }
    return Object.fromEntries(reports.map(({ body, mail }) => [body, mail]))
  }
  const settled = async (n: number, mail: string) => {
    for (let look = 0; look < 200 && (await kept())[report(n).body] !== mail; look++)
      await new Promise((resolve) => setTimeout(resolve, 5))
    assert.equal((await kept())[report(n).body], mail)
  }

  const { ownerMail } = getSingletonServices() as unknown as SingletonServices
  assert.equal(ownerMail.ready, true)
  ownerMail.ready = false
  // Before the owner has set up mail, a report is kept, and only the owner reads it.
  assert.equal(await post(1, '203.0.113.1'), 200)
  assert.equal(await post(1, '203.0.113.1', { ...report(1), body: 'another text' }), 200)
  assert.deepEqual(await kept(), { 'synthetic report 1': 'waiting' })
  assert.equal((await ask('/v1/owner/bug-reports')).status, 401)
  assert.equal(await post(2, '203.0.113.1', { id: 'x', body: 'y' }), 422)
  for (let sent = 4; sent <= 10; sent++) assert.equal(await post(1, '203.0.113.1'), 200)
  assert.equal(await post(1, '203.0.113.1'), 429)

  // Pikku's mail add-on is replaced, so nothing leaves.
  const mails: { to: string; text: string }[] = []
  let refused = { syscall: 'connect' } as object | undefined
  // The connection broke after the message was handed over, so nobody can tell.
  const unclear = { command: 'CONN', code: 'ECONNECTION' }
  const addon = pikkuState('@pikku/addon-email-send', 'function', 'functions').get('emailSend')!
  t.mock.method(addon, 'func', (async (_services: unknown, mail: { to: string; text: string }) => {
    const failure = mail.text.startsWith('synthetic report 3') ? unclear : refused
    if (failure) throw Object.assign(new Error('synthetic'), failure)
    mails.push(mail)
    return { messageId: '1', accepted: [], rejected: [] }
  }) as never)
  ownerMail.ready = true
  assert.equal(await post(2, '203.0.113.2'), 200)
  await settled(2, 'waiting')
  assert.equal(await post(3, '203.0.113.2'), 200)
  await settled(3, 'uncertain')
  assert.equal(mails.length, 0)

  // The next run sends what waits, once, and leaves the unclear one alone.
  refused = undefined
  assert.equal(await post(4, '203.0.113.2'), 200)
  for (const n of [1, 2, 4]) await settled(n, 'sent')
  assert.equal((await kept())['synthetic report 3'], 'uncertain')
  assert.equal(await post(4, '203.0.113.2'), 200)
  assert.deepEqual(
    mails.map(({ to, text }) => [to, text.split('\n')[0]]),
    [1, 2, 4].map((n) => ['jobapplier@benpollack.tech', `synthetic report ${n}`]),
  )
  assert.ok(notSent({ responseCode: 550 }) && notSent({ code: 'EAUTH' }))
  assert.ok(!notSent({ timeoutType: 'SOCKET_TIMEOUT' }) && !notSent(new Error('unknown')))
})
