import { createInterface } from 'node:readline'
import { jobApplierPaths } from '../../job-applier/storage.js'
import type { ConnectorSession } from '../contract.js'
import { openCodex } from './codex-program.js'
import { serversOff, withoutOurTools } from './codex-servers.js'
import { closeWorker } from './codex-turn.js'

// oxlint-disable-next-line typescript/no-explicit-any
export type Rpc = (method: string, params: unknown) => Promise<any>

/** One app-server without a turn, so no model is involved. `home` holds its settings. */
export async function withAppServer<T>(
  use: (rpc: Rpc) => Promise<T>,
  { home, timeoutMs }: { home?: string; timeoutMs: number },
): Promise<T> {
  const child = openCodex(jobApplierPaths().root, home)
  child.stderr.resume()
  const lines = createInterface({ input: child.stdout })
  const iterator = lines[Symbol.asyncIterator]()
  let timedOut = false
  const stop = () => {
    child.kill()
    lines.close()
  }
  child.on('error', stop)
  child.stdin.on('error', stop)
  // pikku-allow-timer: Bound this local session and release it in finally.
  const timeout = setTimeout(() => {
    timedOut = true
    stop()
  }, timeoutMs)
  let id = 0
  async function rpc(method: string, params: unknown) {
    child.stdin.write(JSON.stringify({ id: ++id, method, params }) + '\n')
    while (true) {
      const line = await iterator.next()
      if (line.done) throw Error(timedOut ? 'timeout' : 'connector')
      const msg = JSON.parse(line.value)
      if (msg.method && msg.id != null) throw Error('connector')
      if (msg.id !== id) continue
      if (msg.error) throw Error('connector')
      return msg.result
    }
  }
  try {
    await rpc('initialize', {
      clientInfo: { name: 'job_applier', version: '1.0.0' },
      capabilities: { experimentalApi: true },
    })
    child.stdin.write('{"method":"initialized"}\n')
    return await use(rpc)
  } finally {
    clearTimeout(timeout)
    lines.close()
    await closeWorker(child)
  }
}

/**
 * The person's connectors, called by the app itself in a thread that takes no turn. It throws
 * Error('timeout') or Error('connector'), or whatever `use` throws.
 */
export const withConnectors = <T>(use: (session: ConnectorSession) => Promise<T>) =>
  withAppServer(
    async (rpc) => {
      const {
        thread: { id: threadId },
      } = await rpc('thread/start', {
        ephemeral: true,
        sandbox: 'read-only',
        approvalPolicy: 'never',
        config: { 'features.apps': true, mcp_servers: await serversOff(rpc) },
      })
      if (!(await withoutOurTools(rpc, threadId))) throw Error('connector')
      const server = 'codex_apps'
      const inventory = await rpc('mcpServerStatus/list', { threadId, serverName: server })
      const tools = inventory.data.find((s: { name: string }) => s.name === server)?.tools
      if (!tools) throw Error('connector')
      return await use({
        tools,
        async call(tool, args) {
          const params = { threadId, server, tool, arguments: args }
          const response = await rpc('mcpServer/tool/call', params)
          if (response.isError || !response.structuredContent) throw Error('connector')
          return response.structuredContent
        },
      })
    },
    { timeoutMs: 120_000 },
  )
