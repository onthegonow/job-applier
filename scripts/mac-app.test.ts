// Checks the built Mac app. Runs on macOS once `bun run package:mac` has produced a
// bundle, or against JOB_APPLIER_APP. JOB_APPLIER_APP_LAUNCH=1 also opens the app
// (it shows a window), so quit any running Job Applier first.
import { afterAll, describe, expect, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import app from '../package.json' with { type: 'json' }

const bundle = resolve(
  process.env.JOB_APPLIER_APP ??
    join(import.meta.dir, '../apps/app/src-tauri/target/release/bundle/macos/Job Applier.app'),
)
const wanted =
  process.platform === 'darwin' && (Boolean(process.env.JOB_APPLIER_APP) || existsSync(bundle))
const server = join(bundle, 'Contents/MacOS/pikku-server')
const migrations = join(bundle, 'Contents/Resources/db/sqlite')

const temporary: string[] = []
const running: { kill: (signal?: number) => void }[] = []
function folder() {
  const dir = mkdtempSync(join(tmpdir(), 'job-applier-app-'))
  temporary.push(dir)
  return dir
}
afterAll(() => {
  for (const child of running) child.kill(9)
  for (const dir of temporary) rmSync(dir, { recursive: true, force: true })
})

function plist(key: string) {
  const result = Bun.spawnSync([
    '/usr/bin/plutil',
    '-extract',
    key,
    'raw',
    join(bundle, 'Contents/Info.plist'),
  ])
  return result.stdout.toString().trim()
}

/** Nothing is inherited, so no setting from this shell can point the app at real data. */
function cleanEnv(extra: Record<string, string>) {
  return { PATH: '/usr/bin:/bin', HOME: folder(), ...extra }
}

async function until<T>(what: string, probe: () => Promise<T | undefined>): Promise<T> {
  for (let attempt = 0; attempt < 150; attempt++) {
    const found = await probe().catch(() => undefined)
    if (found !== undefined) return found
    await Bun.sleep(200)
  }
  throw new Error('Timed out waiting for ' + what)
}

function freePort() {
  const probe = Bun.listen({ hostname: '127.0.0.1', port: 0, socket: { data() {} } })
  const { port } = probe
  probe.stop(true)
  return port
}

const get = (port: number, path: string) => fetch(`http://127.0.0.1:${port}${path}`)

describe.skipIf(!wanted)('the Mac app bundle', () => {
  test('has the expected identifier, name and version', () => {
    expect(plist('CFBundleIdentifier')).toBe('tech.benpollack.job-applier')
    expect(plist('CFBundleName')).toBe('Job Applier')
    expect(plist('CFBundleShortVersionString')).toBe(app.version)
  })

  test('contains the server and the migrations', () => {
    expect(existsSync(server)).toBe(true)
    expect(existsSync(join(migrations, '0001-better-auth.sql'))).toBe(true)
  })

  test('the bundled server answers on a free port with temporary data', async () => {
    const data = folder()
    const port = freePort()
    const env = cleanEnv({
      HOST: '127.0.0.1',
      PORT: String(port),
      FRONTEND_URL: `http://127.0.0.1:${port}`,
      PIKKU_DATA_DIR: data,
      JOB_APPLIER_ROOT: data,
      PIKKU_MIGRATIONS_DIR: migrations,
      BETTER_AUTH_SECRET: 'synthetic-test-secret-of-at-least-32-bytes',
      PIKKU_CONTENT_SIGNING_KEY: 'synthetic-test-signing-key-of-32-bytes',
    })
    const migrate = Bun.spawnSync([server, 'db', 'migrate'], { env, cwd: data })
    expect(migrate.exitCode).toBe(0)
    running.push(Bun.spawn([server], { env, cwd: data, stdout: 'ignore', stderr: 'inherit' }))
    const tracker = await until('the tracker', async () => {
      const origin = `http://127.0.0.1:${port}`
      const response = await fetch(origin + '/editor/tracker', {
        method: 'POST',
        headers: { Origin: origin, 'Content-Type': 'application/json' },
        body: '{}',
      })
      return response.ok ? ((await response.json()) as { jobs: unknown[] }) : undefined
    })
    expect(tracker.jobs).toEqual([])
    expect((await get(port, '/app')).headers.get('content-type')).toContain('text/html')
  }, 60_000)

  describe.skipIf(!process.env.JOB_APPLIER_APP_LAUNCH)('when opened', () => {
    const executable = () => join(bundle, 'Contents/MacOS', plist('CFBundleExecutable'))
    const alive = (port: number) =>
      get(port, '/app').then(
        (response) => response.ok,
        () => false,
      )

    for (const [name, signal] of [
      ['quit', 15],
      ['force-killed', 9],
    ] as const) {
      test(`serves the folder named in launch.json and leaves nothing once ${name}`, async () => {
        const home = folder()
        const data = folder()
        const port = freePort()
        const support = join(home, 'Library/Application Support/Job Applier')
        mkdirSync(support, { recursive: true })
        writeFileSync(
          join(support, 'launch.json'),
          JSON.stringify({
            PIKKU_DATA_DIR: data,
            JOB_APPLIER_ROOT: data,
            JOB_APPLIER_PORT: String(port),
          }),
        )
        const shell = Bun.spawn([executable()], {
          env: { PATH: '/usr/bin:/bin', HOME: home },
          stdout: 'ignore',
          stderr: 'inherit',
        })
        running.push(shell)
        await until('the app server', async () => ((await alive(port)) ? true : undefined))
        expect(existsSync(join(data, 'pikku.db'))).toBe(true)
        expect(readFileSync(join(data, 'secrets.json'), 'utf8')).toContain('BETTER_AUTH_SECRET')
        shell.kill(signal)
        await shell.exited
        await until('the server to stop', async () => ((await alive(port)) ? undefined : true))
      }, 90_000)
    }
  })
})
