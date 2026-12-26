import { createInterface } from 'node:readline'
import { jobApplierPaths, openCodex } from '../../job-applier/storage.js'
import type { ConnectorSession } from '../contract.js'
import { closeWorker } from './codex-turn.js'

/**
 * The person's connectors, called by the app itself in a thread that takes no turn, so no model
 * is involved. It throws Error('timeout') or Error('connector'), or whatever `use` throws.
 */
export async function withConnectors<T>(use: (session: ConnectorSession) => Promise<T>) {
  const child = openCodex(jobApplierPaths().root)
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
  // pikku-allow-timer: Bound the read-only local connector session and release it in finally.
  const timeout = setTimeout(() => {
    timedOut = true
    stop()
  }, 120000)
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
    const {
      thread: { id: threadId },
    } = await rpc('thread/start', {
      ephemeral: true,
      sandbox: 'read-only',
      approvalPolicy: 'never',
      config: { 'features.apps': true },
    })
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
  } finally {
    clearTimeout(timeout)
    lines.close()
    await closeWorker(child)
  }
}
