// Runs in its own process. Each way out of the Mac is tried once, with recorders behind it.
import { calls } from './record-outbound.js'
import type { EventEmitter } from 'node:events'
import dgram from 'node:dgram'
import dns from 'node:dns'
import http from 'node:http'
import http2 from 'node:http2'
import https from 'node:https'
import net from 'node:net'
import tls from 'node:tls'
import workers from 'node:worker_threads'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const root = mkdtempSync(join(tmpdir(), 'job-applier-routes-'))
mkdirSync(join(root, 'local'), { recursive: true })
process.env.JOB_APPLIER_ROOT = root
if (process.env.JOB_APPLIER_PREVIEW) {
  process.env.PIKKU_DATA_DIR = join(root, 'data')
  mkdirSync(process.env.PIKKU_DATA_DIR)
  writeFileSync(join(root, 'job-applier-preview.json'), '{}')
}

const src = '../../../src/'
const storage = await import(src + 'job-applier/storage.js')
const { googleSheetsGateway } = await import(src + 'job-applier/google-sheets.js')
const { requirementExtractor } = await import(src + 'job-applier/requirements.js')
const { fetchCompanyPage } = await import(src + 'job-applier/company-research.js')
const { codexTurn } = await import(src + 'job-applier/codex-client.js')
const { openCodex, archiveCodexThread } = await import(src + 'providers/adapters/codex-program.js')
const { lead } = await import('../../../../../scripts/lead.js')
const { writeJson } = storage

const thread = '00000000-0000-4000-8000-000000000000'
const access = { url: 'http://127.0.0.1:9/api', token: 'synthetic' }
writeJson(join(root, 'local/assistant-access.json'), access)
const sheets = googleSheetsGateway('synthetic-token', 'synthetic-spreadsheet')
const named = await import('node:child_process')
const socketError = (socket: EventEmitter) =>
  new Promise((_, reject) => socket.once('error', reject))

const bun = Reflect.get(globalThis, 'Bun') as Record<string, (input: unknown) => unknown>
type Client = new (input?: unknown) => unknown
const clients = bun as unknown as Record<string, Client>
const shared = bun as unknown as Record<string, Record<string, (input: unknown) => unknown>>
// Bun.fetch is read-only, so a listener on this Mac stands in for its recorder.
const { serve } = Reflect.get(globalThis, 'Bun') as {
  serve(options: object): { url: URL }
}
const listener = serve({
  port: 0,
  hostname: '127.0.0.1',
  fetch: () => {
    calls.push('Bun.fetch')
    return new Response('ok')
  },
})
const routes: Record<string, () => unknown> = {
  assistant: () => openCodex(root),
  assistantTurn: () => codexTurn({ root, instruction: 'synthetic', data: {} }),
  assistantArchive: () => archiveCodexThread(root, thread),
  assistantPlugin: () => storage.runProgram({ binary: 'x', args: [], cwd: root, env: {} }, 1000),
  backgroundBrowser: () => storage.openBrowser('/usr/bin/true', join(root, 'local/browser'), []),
  browserFocus: () => storage.focusApplicationTab('https://example.com/form'),
  sheetsRead: () => sheets.read('A1:B2'),
  sheetsWrite: () => sheets.write([{ range: 'A1', values: [['x']] }]),
  requirementsModel: () =>
    requirementExtractor('https://example.com/v1', 'synthetic').extract('text', []),
  companyPage: () => fetchCompanyPage('https://example.com/'),
  leadPoll: () => lead(['poll'], thread),
  spawn: () => named.spawn('/usr/bin/true'),
  exec: () => named.exec('true'),
  execFile: () => named.execFile('/usr/bin/true'),
  fork: () => named.fork('/dev/null'),
  spawnSync: () => named.spawnSync('/usr/bin/true'),
  execSync: () => named.execSync('true'),
  execFileSync: () => named.execFileSync('/usr/bin/true'),
  bunSpawn: () => bun.spawn(['/usr/bin/true']),
  bunSpawnSync: () => bun.spawnSync(['/usr/bin/true']),
  bunShell: () => bun.$(['true']),
  bunConnect: () => bun.connect({ hostname: '127.0.0.1', port: 9, socket: { data() {} } }),
  bunUdp: () => bun.udpSocket({}),
  bunFetch: () => bun.fetch(listener.url.href),
  bunSql: () => new clients.SQL('postgres://127.0.0.1:9/x'),
  bunPostgres: () => new clients.postgres('postgres://127.0.0.1:9/x'),
  bunSharedSql: () => bun.sql(['select 1']),
  bunRedis: () => new clients.RedisClient('redis://127.0.0.1:9'),
  bunSharedRedis: () => shared.redis.get('x'),
  bunS3: () => new clients.S3Client({}),
  bunSharedS3: () => shared.s3.file('x'),
  bunDns: () => shared.dns.lookup('example.com'),
  bunDnsPrefetch: () => shared.dns.prefetch('example.com'),
  bunFetchSession: () => new clients.FetchSession(),
  bunCron: () => bun.cron('x'),
  bunOpenInEditor: () => bun.openInEditor('/dev/null'),
  dnsResolver: () => new dns.Resolver(),
  dnsPromisesResolver: () => new dns.promises.Resolver(),
  worker: () => new Worker('data:text/javascript,fetch("' + listener.url.href + '")'),
  workerThread: () => new workers.Worker('fetch("' + listener.url.href + '")', { eval: true }),
  fetch: () => fetch('http://127.0.0.1:9/'),
  webSocket: () => new WebSocket('ws://127.0.0.1:9/'),
  http: () => socketError(http.get('http://127.0.0.1:9/')),
  https: () => socketError(https.get('https://127.0.0.1:9/')),
  http2: () => socketError(http2.connect('http://127.0.0.1:9/')),
  socket: () => socketError(net.connect(9, '127.0.0.1')),
  tls: () => socketError(tls.connect(9, '127.0.0.1')),
  dns: () => dns.lookup('example.com', () => undefined),
  dnsPromises: () => dns.promises.lookup('example.com'),
  udp: () => dgram.createSocket('udp4'),
}
const results: Record<string, { error: string; calls: string[] }> = {}
for (const [name, run] of Object.entries(routes)) {
  calls.length = 0
  let error = 'none'
  try {
    await Promise.race([run(), new Promise((resolve) => setTimeout(resolve, 3000))])
  } catch (e) {
    error = e instanceof Error ? e.message : String(e)
  }
  results[name] = { error, calls: [...calls] }
}
rmSync(root, { recursive: true, force: true })
process.stdout.write('RESULT' + JSON.stringify(results) + '\n')
process.exit(0)
