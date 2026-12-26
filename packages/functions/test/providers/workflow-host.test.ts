// Shared by the workflow tests; it has none of its own. Runs the app's workflows as its server
// does, in a process of its own that a test can kill.
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createInterface } from 'node:readline'
import { rpcService } from '@pikku/core/rpc'
import { createBunSqliteKysely } from '@pikku/kysely-bun-sqlite'
import { sql } from 'kysely'
import { pikkuServices } from '#pikku/setup'
import '../../.pikku/pikku-bootstrap.gen.js'
import { createLocalServices } from '../../.pikku/pikku-local-services.gen.js'

const quiet = () => {}
export const logger = { info: quiet, warn: quiet, error: quiet, debug: quiet, trace: quiet }

/** The child's own code. `provider` starts a run; without it the host only recovers. */
export async function serve(filename: string, provider?: string) {
  const kysely = createBunSqliteKysely({ filename })
  // The test reads the same file.
  await sql`PRAGMA busy_timeout = 5000`.execute(kysely)
  const local = await createLocalServices({}, { kysely, logger })
  const services = await pikkuServices(async () => ({}))({} as never, local as never)
  const { workflowService } = local
  workflowService.wireQueueWorkers()
  workflowService.startRecovery()
  if (provider) {
    const rpc = rpcService.getContextRPCService(services as never, {})
    const wire = { type: 'internal' }
    const { runId } = await workflowService.startWorkflow('checkText', { provider }, wire, rpc)
    console.log(runId)
  } else console.log('recovering')
}

/** Starts a host and resolves with its first line. */
export async function host(filename: string, provider?: string) {
  const given = [filename, provider].map((value) => JSON.stringify(value)).join()
  const code = `const { serve } = await import(${JSON.stringify(import.meta.url)}); await serve(${given}); setInterval(() => {}, 1000)`
  const child = spawn(process.execPath, ['-e', code], { stdio: ['ignore', 'pipe', 'inherit'] })
  const [line] = await once(createInterface({ input: child.stdout }), 'line')
  return {
    line: String(line),
    async kill() {
      if (child.exitCode !== null || child.signalCode) return
      child.kill('SIGKILL')
      await once(child, 'exit')
    },
  }
}
