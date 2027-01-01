// Loaded once by every worker of `bun run test:unit`. A worker runs many files and loads the app only
// once for all of them. Each file finds empty folders and the same settings, whatever the one before
// it left behind, even when the shell names real folders, so no test can read or change anybody's
// data.
import { mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after } from 'node:test'

// What takes long to make and is the same for every file, such as the migrated database.
process.env.JOB_APPLIER_TEST_CACHE ??= join(tmpdir(), 'job-applier-test-cache')
const folder = mkdtempSync(join(tmpdir(), 'job-applier-unit-'))
process.on('exit', () => rmSync(folder, { recursive: true, force: true }))
// Whatever a test leaves in the temporary folder goes with it.
process.env.TMPDIR = folder
process.env.JOB_APPLIER_ROOT = join(folder, 'root')
process.env.PIKKU_DATA_DIR = join(folder, 'data')
const emptyFolders = () => {
  for (const name of readdirSync(folder))
    rmSync(join(folder, name), { recursive: true, force: true })
  for (const name of ['root', 'data']) mkdirSync(join(folder, name))
}
emptyFolders()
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

const settings = { ...process.env }
const started = process.cwd()
// Before the next file is loaded, so this also holds for what a file does while it loads.
after(() => {
  process.chdir(started)
  for (const name of Object.keys(process.env)) if (!(name in settings)) delete process.env[name]
  Object.assign(process.env, settings)
  emptyFolders()
})
