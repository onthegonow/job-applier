// Shared by the crash test; it has none of its own. Runs the app's workflows in a process of its own
// that a test can kill.
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createInterface } from 'node:readline'
import { rpcService } from '@pikku/core/rpc'
import { createBunSqliteKysely } from '@pikku/kysely-bun-sqlite'
import { sql } from 'kysely'
import { pikkuServices } from '#pikku/setup'
import type { DB } from '#job-db/schema.gen.js'
import '../../.pikku/pikku-bootstrap.gen.js'
import { createLocalServices } from '../../.pikku/pikku-local-services.gen.js'
import { startRuleSuggestions } from '../../src/functions/workflow/learning.function.js'
import { claudeDesktopProvider } from '../../src/providers/adapters/claude-desktop.js'
import { setProviderForTests } from '../../src/providers/registry.js'
import { logger } from './fixture.test.js'

/** The child's own code: one more click on the button, or recovery alone. */
export async function serve(filename: string, click: boolean) {
  const kysely = createBunSqliteKysely<DB>({ filename })
  await sql`PRAGMA busy_timeout = 5000`.execute(kysely)
  setProviderForTests(claudeDesktopProvider({ kysely }))
  const local = await createLocalServices({}, { kysely, logger })
  const services = await pikkuServices(async () => ({}))({} as never, local as never)
  local.workflowService.wireQueueWorkers()
  local.workflowService.startRecovery()
  if (click) {
    const rpc = rpcService.getContextRPCService(services as never, {})
    await startRuleSuggestions.func(services as never, { resume: 'us' }, { rpc } as never)
  }
  console.log('ready')
}

/** Starts a host. The result kills it. */
export async function host(filename: string, click: boolean) {
  const code = `const { serve } = await import(${JSON.stringify(import.meta.url)}); await serve(${JSON.stringify(filename)}, ${click}); setInterval(() => {}, 1000)`
  const child = spawn(process.execPath, ['-e', code], { stdio: ['ignore', 'pipe', 'inherit'] })
  await once(createInterface({ input: child.stdout }), 'line')
  return async () => {
    if (child.exitCode !== null || child.signalCode) return
    child.kill('SIGKILL')
    await once(child, 'exit')
  }
}
