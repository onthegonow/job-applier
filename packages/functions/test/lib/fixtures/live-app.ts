// A made-up data folder and the real server, which can be killed and started again on it.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { TestContext } from 'node:test'
import { sql } from 'kysely'
import { jobApplierPaths } from '../../../src/job-applier/storage.js'
import { openDatabase, quietDatabase, syntheticFiles } from './synthetic.js'
import { mark, report, until } from './until.js'

/** `assistant` is the code of a stand-in Codex program that runs in the data folder. */
export async function liveApp(t: TestContext, assistant: string) {
  const sinceSetup = performance.now()
  const root = mkdtempSync(join(tmpdir(), 'job-applier-live-'))
  const file = join(root, 'data/pikku.db')
  const binary = join(root, 'stand-in-assistant')
  syntheticFiles(root)
  await quietDatabase(file, root)
  writeFileSync(binary, '#!' + process.execPath + ' --no-env-file\n' + assistant, { mode: 0o700 })
  const db = openDatabase(file)
  // The server writes to the same file.
  await sql`pragma busy_timeout=10000`.execute(db)
  let child: ReturnType<typeof spawn> | undefined
  let output = ''
  const kill = async () => {
    if (!child || child.exitCode !== null || child.signalCode) return
    const exit = once(child, 'exit')
    child.kill('SIGKILL')
    await exit
  }
  t.after(async () => {
    mark('whole', sinceSetup)
    report('live')
    await kill()
    await db.destroy()
    rmSync(root, { recursive: true, force: true })
  })
  mark('setup', sinceSetup)
  return {
    root,
    db,
    paths: jobApplierPaths(root),
    output: () => output,
    kill,
    /** The lines a stand-in has written to a file in the data folder. */
    log(name: string) {
      const path = join(root, name)
      return existsSync(path) ? readFileSync(path, 'utf8').trim().split('\n') : []
    },
    /** A dead process's claims last up to a minute. This is that minute passing. */
    async lapse() {
      await sql`update workflow_step set lease_expires_at=1 where lease_expires_at is not null`.execute(
        db,
      )
      await sql`update pikku_lease set expires_at=1`.execute(db)
    },
    /** Has the server run its schedules now. */
    check: () => void child!.kill('SIGUSR2'),
    /** A request from the app's own page. */
    async post(path: string, body: unknown) {
      const origin = 'http://127.0.0.1:' + /READY (\d+)/.exec(output)![1]
      const response = await fetch(origin + path, {
        method: 'POST',
        headers: { Origin: origin, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
      const result = await response.json()
      assert.equal(response.status, 200, JSON.stringify(result) + output)
      return result
    },
    async start() {
      const sinceStart = performance.now()
      output = ''
      const server = spawn(
        process.execPath,
        ['--no-env-file', join(import.meta.dirname, 'live-server.ts')],
        {
          cwd: root,
          stdio: ['ignore', 'pipe', 'pipe'],
          env: {
            HOME: root,
            PATH: process.env.PATH,
            TMPDIR: process.env.TMPDIR,
            JOB_APPLIER_ROOT: root,
            PIKKU_DATA_DIR: join(root, 'data'),
            PIKKU_DATABASE_FILE: file,
            BETTER_AUTH_SECRET: 'synthetic-secret-for-tests-only-00000000',
            JOB_APPLIER_GOOGLE_ACCESS_TOKEN: 'synthetic-token',
            JOB_APPLIER_CODEX_BIN: binary,
          },
        },
      )
      child = server
      server.stdout.on('data', (chunk) => (output += chunk))
      server.stderr.on('data', (chunk) => (output += chunk))
      await until(
        'the server',
        () => {
          assert.equal(server.exitCode ?? server.signalCode, null, output)
          return /READY \d+/.test(output)
        },
        20_000,
      )
      mark('start', sinceStart)
    },
  }
}
