// The app's routes over HTTP and the shipped MCP server, for the assistant tests.
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { setTimeout as sleep } from 'node:timers/promises'
import type { Insertable } from 'kysely'
import { fetch as route } from '#pikku/http'
import { LocalContent } from '@pikku/core/services/local-content'
import { setSingletonServices } from '@pikku/core/state'
import '../../../.pikku/pikku-bootstrap.gen.js'
import type { DB } from '#job-db/schema.gen.js'
import { localSheetStore } from '../../../src/job-applier/local-sheet-store.js'
import { assistantAccess } from '../../../src/providers/task-access.js'
import { taskQueue } from '../../../src/providers/task-queue.js'
import { BackgroundBrowser } from '../../../src/services/background-browser.js'
import { OpenPages } from '../../../src/services/open-pages.js'
import { freshDatabase } from './synthetic.js'

const integration = (path: string) =>
  fileURLToPath(new URL('../../../../../integrations/' + path, import.meta.url))
export const plugin = integration('claude-desktop/')
export const chatGptPlugin = integration('chatgpt-desktop/plugins/job-applier/')

/** A database with every migration of the app. */
export const database = (filename?: string) => freshDatabase(filename)

/** What the Claude app's settings on this temporary Mac say of the plugin. */
export function claudeHasPlugin(there = true) {
  const folder = process.env.CLAUDE_CONFIG_DIR!
  mkdirSync(folder, { recursive: true })
  const enabledPlugins = there ? { 'job-applier@job-applier': true } : {}
  writeFileSync(join(folder, 'settings.json'), JSON.stringify({ enabledPlugins }))
}

/** Chooses the main thread, as the app keeps it. */
export const bindTo = (
  db: Awaited<ReturnType<typeof database>>,
  assistant: 'codex' | 'claude',
  more: Partial<Insertable<DB['jobApplierMainThread']>> = {},
) => {
  const row = {
    assistant,
    thread: randomUUID(),
    automation: assistant === 'codex' ? 'heartbeat-1' : null,
    wake: assistant === 'codex' ? ('message' as const) : ('plugin' as const),
    boundMs: null,
    polledMs: null,
    ...more,
  }
  return db
    .insertInto('jobApplierMainThread')
    .values({ id: 1, cursor: 'synthetic', ...row })
    .onConflict((c) => c.column('id').doUpdateSet(row))
    .execute()
}

/** The app's file storage, in this folder. */
export const contentIn = (root: string, logger: unknown) =>
  new LocalContent(
    {
      localFileUploadPath: join(root, 'content'),
      uploadUrlPrefix: '/upload',
      assetUrlPrefix: '/content',
    },
    logger as never,
    'test-signing-key',
  )

/** The app's own routes and middleware over a temporary folder and database. */
export async function assistantServer() {
  const root = mkdtempSync(join(tmpdir(), 'job-applier-assistant-'))
  const db = await database()
  const logged: string[] = []
  const log = (...parts: unknown[]) => void logged.push(parts.map(String).join(' '))
  const logger = { info: log, warn: log, error: log, debug: log, trace: log, setLevel() {} }
  const variables = { get: async () => undefined }
  const content = contentIn(root, logger)
  /** Stands in for the event hub: what an open page does when it hears something. */
  const hub = { hear: async (_topic: string, _data: unknown) => {} }
  /** How long an open page has to take a request and to show it, in milliseconds. */
  const pageLimits = { take: 5, show: 5 }
  setSingletonServices({
    kysely: db,
    content,
    catalogSheets: localSheetStore(db),
    backgroundBrowser: new BackgroundBrowser(db),
    openPages: new OpenPages(pageLimits),
    eventHub: { publish: async (topic: string, data: unknown) => void hub.hear(topic, data) },
    logger,
    variables,
  } as unknown as Parameters<typeof setSingletonServices>[0])
  const requests: string[] = []
  const server = createServer((req, res) => {
    void (async () => {
      const chunks: Buffer[] = []
      for await (const chunk of req) chunks.push(chunk as Buffer)
      requests.push(req.url ?? '')
      const answer = await route(
        new Request(`http://${req.headers.host}${(req.url ?? '').replace(/^\/api/, '')}`, {
          method: req.method,
          headers: req.headers as Record<string, string>,
          ...(chunks.length ? { body: Buffer.concat(chunks) } : {}),
        }),
      )
      res.writeHead(answer.status, Object.fromEntries(answer.headers))
      res.end(Buffer.from(await answer.arrayBuffer()))
    })()
  })
  const listen = (port = 0) =>
    new Promise<number>((resolve) =>
      server.listen(port, '127.0.0.1', () => resolve((server.address() as AddressInfo).port)),
    )
  const port = await listen()
  const before = { root: process.env.JOB_APPLIER_ROOT, url: process.env.FRONTEND_URL }
  process.env.JOB_APPLIER_ROOT = root
  process.env.FRONTEND_URL = `http://127.0.0.1:${port}`
  const access = assistantAccess()
  const stop = () =>
    new Promise<void>((resolve) => {
      server.close(() => resolve())
      server.closeAllConnections()
    })
  return {
    root,
    db,
    content,
    hub,
    pageLimits,
    queue: taskQueue(db),
    access,
    logged,
    requests,
    stop,
    start: () => listen(port),
    async close() {
      await stop()
      await db.destroy()
      if (before.root === undefined) delete process.env.JOB_APPLIER_ROOT
      else process.env.JOB_APPLIER_ROOT = before.root
      if (before.url === undefined) delete process.env.FRONTEND_URL
      else process.env.FRONTEND_URL = before.url
      rmSync(root, { recursive: true, force: true })
    },
  }
}

type Reply = { id?: number; method?: string; result?: Record<string, unknown>; error?: unknown }

/** Speaks to the shipped MCP server over stdio, as the desktop app does. */
export function mcpClient(
  root: string,
  config: { command: string; args: string[]; env?: object } = JSON.parse(
    readFileSync(join(plugin, '.mcp.json'), 'utf8'),
  ).mcpServers.tasks,
) {
  const args = config.args.map((arg) => arg.replace('${CLAUDE_PLUGIN_ROOT}', plugin))
  const child = spawn(config.command, args, {
    env: { HOME: root, PATH: process.env.PATH, JOB_APPLIER_ROOT: root, ...config.env },
    stdio: ['pipe', 'pipe', 'pipe'],
  })
  const transcript: string[] = []
  child.stderr.on('data', (chunk) => transcript.push(String(chunk)))
  /** What the server said without being asked. */
  const notices: string[] = []
  const pending = new Map<number, (reply: Reply) => void>()
  createInterface({ input: child.stdout }).on('line', (line) => {
    const reply = JSON.parse(line) as Reply
    if (reply.method) return void notices.push(reply.method)
    pending.get(reply.id ?? -1)?.(reply)
  })
  let next = 0
  const request = (method: string, params: unknown = {}) =>
    new Promise<Reply>((resolve) => {
      const id = ++next
      pending.set(id, resolve)
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n')
    })
  const ready = request('initialize', { protocolVersion: '2025-06-18', capabilities: {} })
  return {
    ready,
    request,
    notices,
    stderr: () => transcript.join(''),
    commandLine: [config.command, ...args].join(' '),
    notify: (method: string) =>
      void child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method }) + '\n'),
    async tool(name: string, given: Record<string, unknown> = {}, _meta?: object) {
      const { result } = await request('tools/call', { name, arguments: given, _meta })
      const { content, isError } = result as { content: { text: string }[]; isError?: boolean }
      return { text: content[0].text, isError: Boolean(isError) }
    },
    close: () => void child.kill(),
  }
}

export type McpClient = ReturnType<typeof mcpClient>

/** Claims the first waiting task as a worker does. */
export async function claimNext(client: McpClient) {
  for (;;) {
    const { tasks } = JSON.parse((await client.tool('list_tasks')).text) as {
      tasks: { taskId: string }[]
    }
    if (tasks.length) {
      const claim = await client.tool('claim_task', { taskId: tasks[0].taskId })
      return {
        taskId: tasks[0].taskId,
        ...(JSON.parse(claim.text) as {
          claimToken: string
          prompt: string
          parts: number
          answerSchema: object
        }),
      }
    }
    await sleep(10)
  }
}

export const pluginFiles = (folder = plugin) =>
  readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name))
