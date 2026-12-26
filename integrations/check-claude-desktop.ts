// Offers one synthetic task to the Claude desktop app and prints how it went, never the text.
// Set the same JOB_APPLIER_ROOT, JOB_APPLIER_RUNTIME_DB and FRONTEND_URL as the running server.
import { createBunSqliteKysely } from '@pikku/kysely-bun-sqlite'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { claudeDesktopProvider } from '../packages/functions/src/providers/adapters/claude-desktop.js'

const { JOB_APPLIER_ROOT, JOB_APPLIER_RUNTIME_DB, FRONTEND_URL } = process.env
if (!JOB_APPLIER_ROOT || !JOB_APPLIER_RUNTIME_DB || !FRONTEND_URL)
  throw new Error('Set JOB_APPLIER_ROOT, JOB_APPLIER_RUNTIME_DB and FRONTEND_URL first.')

const kysely = createBunSqliteKysely({ filename: JOB_APPLIER_RUNTIME_DB }) as NonNullable<
  NonNullable<Parameters<typeof claudeDesktopProvider>[0]>['kysely']
>
const provider = claudeDesktopProvider({ kysely })
const control = new AbortController()
process.once('SIGINT', () => control.abort())
console.log('Before:', await provider.check(control.signal))
console.log('Task offered. Press Control-C to cancel it.')
const result = await provider.run({
  taskId: 'check-' + randomUUID(),
  capability: 'text',
  prompt: 'This is a synthetic check. Reply with JSON whose field `sum` is 19 plus 23.',
  schema: z.object({ sum: z.number() }),
  effort: 'medium',
  tools: [],
  deadlineMs: 5 * 60_000,
  signal: control.signal,
})
console.log(result.ok ? `Answered. Correct: ${result.value.sum === 42}` : result.error, result.run)
console.log('After:', await provider.check(control.signal))
await kysely.destroy()
