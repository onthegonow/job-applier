// Live check, not part of `bun test`: `bun scripts/check-text-isolation.ts`.
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import {
  closeWorker,
  homeVariables,
  openAppServer,
} from '../packages/functions/src/providers/adapters/app-server.js'
import { isolatedThread } from '../packages/functions/src/providers/adapters/isolation.js'

/**
 * Starts the installed app-server on an empty, signed-out home holding one canary
 * MCP server that only touches a marker file. No turn is started, and the person's
 * own home and settings are never read.
 */
async function probe(isolated: boolean) {
  const home = mkdtempSync(join(tmpdir(), 'isolation-check-'))
  const marker = join(home, 'marker')
  writeFileSync(
    join(home, 'config.toml'),
    `[mcp_servers.canary]\ncommand = "/usr/bin/touch"\nargs = [${JSON.stringify(marker)}]\n`,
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
    const options: Record<string, unknown> = isolatedThread(home, 'Synthetic check.')
    // Without these three, the options are those of the isolated mode before the fix.
    if (!isolated) {
      delete options.isolatedDynamicTools
      delete options.environments
      delete options.baseInstructions
    }
    const started = await request('thread/start', options)
    if (!started.result) throw new Error('thread/start: ' + started.error?.message)
    const threadId = started.result.thread.id
    const list = await request('mcpServerStatus/list', { threadId })
    // pikku-allow-timer: Give a server that was started time to leave its marker.
    await new Promise((resolve) => setTimeout(resolve, 2000))
    return {
      isolatedDynamicToolsSent: isolated,
      confirmed: started.result.isolatedDynamicTools ?? null,
      servers: (list.result.data as { name: string }[]).map((server) => server.name),
      markerExists: existsSync(marker),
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

const before = await probe(false)
const after = await probe(true)
console.log(JSON.stringify({ before, after }, null, 2))
process.exit(after.confirmed === true && !after.servers.length && !after.markerExists ? 0 : 1)
