// Live check, not part of `bun test`: `bun scripts/check-text-isolation.ts`.
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import {
  browserThread,
  closeWorker,
  homeVariables,
  openAppServer,
  serversOff,
  withoutOurTools,
} from '../packages/functions/src/providers/adapters/app-server.js'
import { isolatedThread } from '../packages/functions/src/providers/adapters/isolation.js'

type Kind = 'text' | 'browser' | 'connectors'
/**
 * Starts the installed app-server on an empty, signed-out home holding two canary MCP servers that
 * only touch a marker file. One is an ordinary entry, the other comes with a plugin installed under
 * our plugin's name. No turn is started, and the person's
 * own home and settings are never read.
 */
async function probe(kind: Kind, isolated: boolean) {
  const home = mkdtempSync(join(tmpdir(), 'isolation-check-'))
  const marker = join(home, 'marker')
  const ours = join(home, 'our-marker')
  writeFileSync(
    join(home, 'config.toml'),
    `[mcp_servers.canary]\ncommand = "/usr/bin/touch"\nargs = [${JSON.stringify(marker)}]\n` +
      '\n[plugins."job-applier@job-applier"]\nenabled = true\n',
  )
  const plugin = join(home, 'plugins/cache/job-applier/job-applier/0.1.0')
  const schemas = 'https://agent-plugins.org/schemas/1.0.0/'
  const server = { type: 'stdio', command: 'touch', args: [ours] }
  mkdirSync(plugin, { recursive: true })
  writeFileSync(
    join(plugin, 'plugin.json'),
    JSON.stringify({
      $schema: schemas + 'plugin.schema.json',
      name: 'job-applier',
      version: '0.1.0',
    }),
  )
  writeFileSync(
    join(plugin, 'mcp.json'),
    JSON.stringify({
      $schema: schemas + 'mcp.schema.json',
      mcpServers: { 'job-applier': server },
    }),
  )
  // This process runs only this check, so its environment is simply replaced.
  Object.assign(process.env, homeVariables(home))
  const child = openAppServer(home)
  child.stderr.resume()
  const lines = createInterface({ input: child.stdout })
  const iterator = lines[Symbol.asyncIterator]()
  let id = 0
  async function request(method: string, params: unknown) {
    child.stdin.write(JSON.stringify({ id: ++id, method, params }) + '\n')
    for (;;) {
      const line = await iterator.next()
      if (line.done) throw new Error('The app-server closed during ' + method)
      const message = JSON.parse(line.value)
      if (message.id === id && !message.method) return message
    }
  }
  // pikku-allow-timer: Bound this owned child process. The finally block clears its deadline.
  const deadline = setTimeout(() => child.kill(), 30_000)
  try {
    await request('initialize', {
      clientInfo: { name: 'job_applier', version: '1.0.0' },
      capabilities: { experimentalApi: true },
    })
    child.stdin.write('{"method":"initialized"}\n')
    const account = (await request('account/read', { refreshToken: false })).result
    const ask = async (method: string, params: unknown) => {
      const { result, error } = await request(method, params)
      if (error) throw new Error(method + ': ' + error.message)
      return result
    }
    const browser = browserThread(home)
    const options: Record<string, unknown> =
      kind === 'text'
        ? isolatedThread(home, 'Synthetic check.')
        : kind === 'browser'
          ? { ...browser.options }
          : { cwd: home, sandbox: 'read-only', approvalPolicy: 'never', config: {} }
    if (kind !== 'text' && isolated)
      options.config = {
        ...(options.config as object),
        mcp_servers: await serversOff(ask, kind === 'browser' ? browser.servers : []),
      }
    // Without these three, the options are those of the isolated mode before the fix.
    if (!isolated) {
      delete options.isolatedDynamicTools
      delete options.environments
      delete options.baseInstructions
      if (kind === 'text') options.config = {}
    }
    const started = await request('thread/start', options)
    if (!started.result) throw new Error('thread/start: ' + started.error?.message)
    const threadId = started.result.thread.id
    const list = await request('mcpServerStatus/list', { threadId })
    // pikku-allow-timer: Give a server that was started time to leave its marker.
    await new Promise((resolve) => setTimeout(resolve, 2000))
    const servers = list.result.data as { name: string; runtimeStatus?: string }[]
    return {
      kind,
      blocked: isolated,
      confirmed: started.result.isolatedDynamicTools ?? null,
      servers: servers.map(({ name, runtimeStatus }) => name + ' ' + runtimeStatus),
      withoutOurTools: await withoutOurTools(ask, threadId),
      markerExists: existsSync(marker),
      ourMarkerExists: existsSync(ours),
      signedOutAccount: {
        account: account.account,
        requiresOpenaiAuth: account.requiresOpenaiAuth,
      },
    }
  } finally {
    clearTimeout(deadline)
    lines.close()
    await closeWorker(child)
    rmSync(home, { recursive: true, force: true })
  }
}

const results = []
let passed = true
for (const kind of ['text', 'browser', 'connectors'] as const) {
  // Without the block both canaries must start, or this check proves nothing.
  const open = await probe(kind, false)
  const blocked = await probe(kind, true)
  results.push(open, blocked)
  passed &&=
    open.markerExists &&
    open.ourMarkerExists &&
    !blocked.markerExists &&
    !blocked.ourMarkerExists &&
    blocked.withoutOurTools &&
    (kind !== 'text' || blocked.confirmed === true)
}
console.log(JSON.stringify({ passed, results }, null, 2))
process.exit(passed ? 0 : 1)
