// A made-up data folder and a real server that can be killed and started again on it.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { migrate } from '@pikku/migrator-sql'
import { SqliteMigrationExecutor, loadSqliteRuntime } from '@pikku/migrator-sql/sqlite'
import { KyselyWorkflowRunService } from '@pikku/kysely'
import { createBunSqliteKysely } from '@pikku/kysely-bun-sqlite'
import { sql } from 'kysely'
import type { DB } from '#job-db/schema.gen.js'
import { jobApplierPaths } from '../../../src/job-applier/storage.js'
import { migrations } from './synthetic.js'

export const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

// Pikku waits up to a minute before it takes over the work of a process that died.
export async function until<T>(
  what: string,
  read: () => Promise<T | undefined | false>,
  ms = 20_000,
) {
  for (let i = 0; i < 1000; i++) {
    const value = await read()
    if (value) return value
    await pause(100)
  }
  return assert.fail('Timed out waiting for ' + what)
}

export async function liveApp() {
  const root = mkdtempSync(join(tmpdir(), 'job-applier-live-'))
  const file = join(root, 'data/pikku.db')
  mkdirSync(join(root, 'data'))
  const handle = (await loadSqliteRuntime()).open(file)
  await migrate(new SqliteMigrationExecutor(handle), migrations)
  handle.close()
  const db = createBunSqliteKysely<DB>({ filename: file })
  // The server writes to the same file.
  await sql`PRAGMA busy_timeout = 10000`.execute(db)
  const runs = new KyselyWorkflowRunService(
    db as unknown as ConstructorParameters<typeof KyselyWorkflowRunService>[0],
  )
  let child: ReturnType<typeof spawn> | undefined
  const kill = async () => {
    if (!child || child.exitCode !== null || child.signalCode) return
    const exit = once(child, 'exit')
    child.kill('SIGKILL')
    await exit
  }
  return {
    root,
    db,
    runs,
    paths: jobApplierPaths(root),
    kill,
    async start(crashBefore = '') {
      await kill()
      const server = spawn(
        process.execPath,
        ['--no-env-file', join(import.meta.dirname, 'crash-server.ts')],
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
            TEST_CRASH_BEFORE: crashBefore,
          },
        },
      )
      child = server
      let output = ''
      server.stdout.on('data', (chunk) => (output += chunk))
      server.stderr.on('data', (chunk) => (output += chunk))
      const port = await until('the server', async () => {
        assert.equal(server.exitCode ?? server.signalCode, null, output)
        return /READY (\d+)/.exec(output)?.[1]
      })
      const origin = 'http://127.0.0.1:' + port
      return {
        output: () => output,
        exited: () => server.signalCode,
        async post(path: string, body: unknown) {
          const response = await fetch(origin + path, {
            method: 'POST',
            headers: { Origin: origin, 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
          })
          const result = await response.json()
          assert.equal(response.status, 200, JSON.stringify(result) + output)
          return result
        },
      }
    },
    async close() {
      await kill()
      await db.destroy()
      rmSync(root, { recursive: true, force: true })
    },
  }
}
