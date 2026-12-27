// Loaded before every file of `bun run test:unit`. Each one gets its own empty folders, even when
// the shell names real ones, so no test can read or change anybody's data.
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after } from 'node:test'

// What takes long to make and is the same for every file, such as the migrated database.
process.env.JOB_APPLIER_TEST_CACHE ??= join(tmpdir(), 'job-applier-test-cache')
const folder = mkdtempSync(join(tmpdir(), 'job-applier-unit-'))
after(() => rmSync(folder, { recursive: true, force: true }))
// Whatever a test leaves in the temporary folder goes with it.
process.env.TMPDIR = folder
for (const [name, value] of Object.entries({ JOB_APPLIER_ROOT: 'root', PIKKU_DATA_DIR: 'data' })) {
  process.env[name] = join(folder, value)
  mkdirSync(join(folder, value))
}
// Nothing here may start the assistant installed on this Mac. Tests bring their own stand-in.
process.env.JOB_APPLIER_CODEX_BIN = join(folder, 'no-assistant')
// Nor may anything read or change that assistant's own settings.
process.env.CODEX_HOME = join(folder, 'assistant-settings')
process.env.JOB_APPLIER_CLAUDE_BIN = join(folder, 'no-assistant')
// The background browser is only started by the test that names a real one.
process.env.JOB_APPLIER_BROWSER_BIN = join(folder, 'no-browser')
process.env.CLAUDE_CONFIG_DIR = join(folder, 'claude-settings')
// Settings that would point a test at a live database or Sheet, or turn preview on.
for (const name of [
  'JOB_APPLIER_API',
  'JOB_APPLIER_GOOGLE_ACCESS_TOKEN',
  'JOB_APPLIER_PREVIEW',
  'JOB_APPLIER_RUNTIME_DB',
  'PIKKU_DATABASE_FILE',
])
  delete process.env[name]
