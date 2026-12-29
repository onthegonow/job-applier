// Loaded into `pikku scenario run` before it starts (`bun --preload`, see `scenario:run` in
// package.json). It gives that process, and the `pikku dev` it spawns, made-up data in a temporary
// folder instead of the settings and folders of whoever runs it. The folder goes when Pikku ends.
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { chatGptApp } from '../../../../src/providers/adapters/apps.js'
import { plainRenderer } from '../areas/documents.js'
import { linkedInPages } from '../areas/job-search.js'
import { chatGptProgram, claudeProgram } from '../assistant-programs.js'
import { chromeProgram } from '../stand-in-chrome.js'
import { makeHome } from '../onboarding/home.js'
import { newPerson } from '../onboarding/personas.js'
import { approvalSeconds, flowFolders } from './folders.js'

// The spawned server inherits all of this, and may load this file as well.
if (!process.env.LIVE_SERVER_PROGRAMS) {
  const data = process.env.SCENARIO_DATA
  if (data !== 'filled' && data !== 'empty') throw new Error('Start this with `bun run scenarios`.')
  const folders = await flowFolders(data)
  const { base, home, root, env, programs } = folders
  // The app makes a PDF with Bun and a script of its own. This program prints the text it is given.
  // Bun itself may not start, which also keeps `pikku dev` from generating code during the run.
  const renderer = folders.program('bin/renderer', plainRenderer.code)
  folders.put('app/' + plainRenderer.path, plainRenderer.code)
  // `pikku dev` keeps the emails built with `bun run watch`, and `--spawn` cannot turn that off. The
  // server finds this one instead, so that no program called `bun` can do anything.
  folders.program('bin/bun', '')
  programs.push('bun')
  if (data === 'empty') makeHome(home, newPerson)
  else {
    // The assistants' own programs, as far as the app starts them itself.
    folders.put('chatgpt/plan.json', '{}')
    env[chatGptApp.override] = folders.program('chatgpt/program', chatGptProgram)
    env.JOB_APPLIER_CLAUDE_BIN = folders.program('claude-installer', claudeProgram)
    // Nobody is signed in there at first. Its sign-in page lets a person in the second time.
    const signIn = {
      '/feed/': { otherwise: '/login' },
      '/login': { signs: 'in', onward: '/feed/' } as const,
    }
    const browser = chromeProgram(linkedInPages(signIn))
    env.JOB_APPLIER_BROWSER_BIN = folders.program('bin/browser', browser)
    // Without the message that waits in the shared files, for a job this tracker does not have.
    folders.put('app/local/outreach/queue.json', JSON.stringify({ boards: {} }))
  }
  const servers = join(base, 'servers')
  const database = join(root, 'data/pikku.db')

  // Nothing of the shell's own settings is passed on.
  for (const name of Object.keys(process.env))
    if (!['PATH', 'CI', 'JOB_APPLIER_TEST_CACHE'].includes(name)) delete process.env[name]
  Object.assign(process.env, env, {
    HOME: home,
    FLOW_TEMPORARY: base,
    TMPDIR: join(base, 'tmp'),
    JOB_APPLIER_ROOT: root,
    JOB_APPLIER_RUNTIME_DB: database,
    PIKKU_DATABASE_FILE: database,
    PIKKU_RUNTIME_DIR: join(base, 'runtime'),
    PIKKU_SERVER_PID_FILE: servers,
    PIKKU_CONTENT_SIGNING_KEY: 'synthetic-test-signing-key-of-32-bytes',
    BETTER_AUTH_SECRET: 'synthetic-secret-for-tests-only-00000000',
    JOB_APPLIER_RENDER_BUN: renderer,
    LIVE_SERVER_PROGRAMS: JSON.stringify(programs),
    JOB_APPLIER_OUTREACH_APPROVAL_SECONDS: String(approvalSeconds),
    // Pikku fills in what is missing from the checkout's own .env, which may name real services.
    JOB_APPLIER_GOOGLE_ACCESS_TOKEN: '',
    JOB_APPLIER_LLM_URL: '',
    JOB_APPLIER_API: '',
  })
  // Loaded only now: the app's code reads the variables above.
  if (data === 'filled') await (await import('./seeds.js')).seedTracker(database, root)

  process.once('SIGHUP', () => process.exit(1))
  process.once('exit', () => {
    // Pikku asks its server to stop and does not wait. This server has nothing to save.
    const groups = existsSync(servers) ? readFileSync(servers, 'utf8').trim().split('\n') : []
    for (const group of groups)
      try {
        process.kill(-Number(group), 'SIGKILL')
      } catch {
        // It has ended.
      }
    folders.remove()
  })
}
