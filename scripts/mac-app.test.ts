// Checks the built Mac app. Runs on macOS once `bun run package:mac` has produced a
// bundle, or against JOB_APPLIER_APP. JOB_APPLIER_APP_LAUNCH=1 also launches the app,
// which needs a debug bundle so that it opens no window:
//   (cd apps/app && bunx tauri build --debug --bundles app)
// Quit any running Job Applier first. The signing checks run on a signed bundle only.
import { afterAll, describe, expect, test } from 'bun:test'
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import app from '../package.json' with { type: 'json' }
import release from '../release/settings.json' with { type: 'json' }
import conf from '../apps/app/src-tauri/tauri.macos.conf.json' with { type: 'json' }
import { leaks } from './check-mac-privacy.mjs'
import { channel } from './release/channel.ts'
import { checkServer, checkSignature, programs } from './sign-mac.mjs'

const bundle = resolve(
  process.env.JOB_APPLIER_APP ??
    join(import.meta.dir, `../apps/app/src-tauri/target/release/bundle/macos/${channel.name}.app`),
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

const run = (...command: string[]) => {
  const result = Bun.spawnSync(command)
  return { ok: result.success, text: result.stdout.toString() + result.stderr.toString() }
}
const signed =
  wanted && run('/usr/bin/codesign', '-dvv', bundle).text.includes('Developer ID Application')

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
const answers = (port: number) =>
  get(port, '/app').then(
    (response) => response.ok,
    () => false,
  )

/** Migrates `data` and serves it with the bundled server, as the app does. */
function serve(data: string, port: number) {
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
  return { env, port }
}

const later = '9999-of-a-newer-version.sql'
/** Fills `data` as a version with one more migration leaves it, and gives the database's bytes. */
function newerData(data: string) {
  const all = folder()
  cpSync(migrations, all, { recursive: true })
  writeFileSync(join(all, later), 'CREATE TABLE of_a_newer_version (id INTEGER);')
  const env = cleanEnv({ PIKKU_DATA_DIR: data, PIKKU_MIGRATIONS_DIR: all })
  const made = Bun.spawnSync([server, 'db', 'migrate'], { env, cwd: data })
  expect(made.exitCode).toBe(0)
  return readFileSync(join(data, 'pikku.db'))
}

describe.skipIf(!wanted)('the Mac app bundle', () => {
  test('has the expected identifier, name and version', () => {
    expect(plist('CFBundleIdentifier')).toBe(channel.identifier)
    expect(plist('CFBundleName')).toBe(channel.name)
    expect(plist('CFBundleShortVersionString')).toBe(app.version)
  })

  test('its server has the same version', () => {
    const { stdout } = Bun.spawnSync([server, 'version'], { env: cleanEnv({}), cwd: folder() })
    expect(stdout.toString().trim().split('\n').at(-1)).toBe(app.version)
  })

  test('contains the server and the migrations', () => {
    expect(existsSync(server)).toBe(true)
    expect(existsSync(join(migrations, '0001-better-auth.sql'))).toBe(true)
  })

  test('the bundled server answers on a free port with temporary data', async () => {
    const { port } = serve(folder(), freePort())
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

  // The app compares these names with its own before it lets a server on the data. See prepare.rs.
  test('the server names every migration of the data, and looking changes nothing', () => {
    const data = folder()
    const before = newerData(data)
    const env = cleanEnv({ PIKKU_DATA_DIR: data, PIKKU_MIGRATIONS_DIR: migrations })
    const status = Bun.spawnSync([server, 'db', 'status'], { env, cwd: data }).stdout.toString()
    const names = [...readdirSync(migrations).filter((name) => name.endsWith('.sql')), later]
    for (const name of names) expect(status).toContain(`applied  ${name}  `)
    expect(status).toContain(`${names.length} applied, 0 pending.`)
    expect(readFileSync(join(data, 'pikku.db')).equals(before)).toBe(true)
  }, 60_000)

  test('a second server on the same data folder refuses to start', async () => {
    const data = folder()
    const first = serve(data, freePort())
    await until('the first server', async () => (await answers(first.port)) || undefined)
    for (const args of [['db', 'migrate'], []]) {
      const second = Bun.spawnSync([server, ...args], { env: first.env, cwd: data })
      expect(second.exitCode).toBe(75)
      expect(second.stderr.toString()).toContain('Another Job Applier server is already using')
    }
  }, 60_000)

  test('says which Macs it runs on, and no program inside needs a newer one', () => {
    const minimum = plist('LSMinimumSystemVersion')
    expect(minimum).toBe(conf.bundle.macOS.minimumSystemVersion)
    for (const path of programs(bundle)) {
      expect(run('/usr/bin/lipo', '-archs', path).text.trim()).toBe('arm64')
      const needs = /minos (\S+)/.exec(run('/usr/bin/vtool', '-show-build', path).text)![1]
      expect(Bun.semver.order(needs + '.0', minimum + '.0')).toBeLessThanOrEqual(0)
    }
  })

  test('holds no personal detail of whoever built it', () => {
    expect(leaks(bundle)).toEqual([])
    // The search does find one, in either encoding and any case.
    const planted = folder()
    writeFileSync(join(planted, 'a'), 'x' + homedir().toUpperCase())
    writeFileSync(join(planted, 'b'), Buffer.from(homedir(), 'utf16le'))
    writeFileSync(join(planted, 'c'), plist('CFBundleIdentifier'))
    for (const encoding of ['utf8', 'utf16le'] as const)
      writeFileSync(join(planted, 'd-' + encoding), Buffer.from(release.supportEmail, encoding))
    const found = leaks(planted).join()
    expect(found).toContain('the home folder in a')
    expect(found).toContain('the home folder in b')
    expect(found).not.toContain('in c')
    expect(found).not.toContain('in d')
  }, 60_000)

  describe.skipIf(!signed)('when signed', () => {
    test('every program has our Developer ID and the hardened runtime', () => {
      const verified = run('/usr/bin/codesign', '--verify', '--deep', '--strict', bundle)
      expect(verified).toEqual({ ok: true, text: '' })
      expect(programs(bundle).length).toBe(2)
      for (const path of programs(bundle)) checkSignature(path)
    })

    test('the server may only compile code at run time, and the window nothing extra', () => {
      const rights = (path: string) =>
        run('/usr/bin/codesign', '-d', '--entitlements', '-', path).text.match(/com\.apple\.\S+/g)
      // `release:mac` compiles the libraries in unsigned. See release/server.entitlements.
      const libraries = process.env.JOB_APPLIER_RELEASE
        ? ['com.apple.security.cs.disable-library-validation']
        : []
      expect(rights(server)).toEqual(['com.apple.security.cs.allow-jit', ...libraries])
      expect(rights(bundle)).toBeNull()
    })

    test('the server loads its signed libraries', () => checkServer(bundle), 60_000)
  })

  describe.skipIf(!process.env.JOB_APPLIER_APP_LAUNCH)('when launched', () => {
    const executable = () => join(bundle, 'Contents/MacOS', plist('CFBundleExecutable'))

    /** A temporary HOME whose launch.json names a temporary copy with a database. */
    function setUp() {
      const home = folder()
      const data = folder()
      const port = freePort()
      writeFileSync(join(data, 'pikku.db'), '')
      const support = join(home, 'Library/Application Support', channel.name)
      mkdirSync(support, { recursive: true })
      writeFileSync(
        join(support, 'launch.json'),
        JSON.stringify({
          PIKKU_DATA_DIR: data,
          JOB_APPLIER_ROOT: data,
          JOB_APPLIER_PORT: String(port),
        }),
      )
      return { home, data, port }
    }

    function launch(home: string) {
      // A release build ignores the variable and would open a window.
      expect(bundle).toContain('/target/debug/')
      const shell = Bun.spawn([executable()], {
        env: { PATH: '/usr/bin:/bin', HOME: home, JOB_APPLIER_TEST_NO_WINDOW: '1' },
        stdout: 'ignore',
        stderr: 'pipe',
      })
      running.push(shell)
      return shell
    }

    const serverOf = (pid: number) =>
      Number(
        Bun.spawnSync(['/usr/bin/pgrep', '-P', String(pid)])
          .stdout.toString()
          .trim(),
      )
    const isAlive = (pid: number) => Bun.spawnSync(['/bin/kill', '-0', String(pid)]).exitCode === 0
    /** Whether a new server could take the data folder now. */
    const isFree = (data: string) =>
      Bun.spawnSync([server, 'db', 'status'], {
        env: cleanEnv({ PIKKU_DATA_DIR: data, PIKKU_MIGRATIONS_DIR: migrations }),
        cwd: data,
      }).exitCode === 0

    /** The quit that the Dock and Cmd+Q ask for, with no Apple event permission. */
    function quit(pid: number) {
      const result = Bun.spawnSync([
        '/usr/bin/osascript',
        '-l',
        'JavaScript',
        '-e',
        `ObjC.import('AppKit'); $.NSRunningApplication.runningApplicationWithProcessIdentifier(${pid}).terminate`,
      ])
      expect(result.stdout.toString().trim()).toBe('true')
    }

    test('quitting through macOS ends the server before the app is gone', async () => {
      const { home, data, port } = setUp()
      const shell = launch(home)
      await until('the app server', async () => (await answers(port)) || undefined)
      expect(readFileSync(join(data, 'secrets.json'), 'utf8')).toContain('BETTER_AUTH_SECRET')
      const child = serverOf(shell.pid)
      expect(isAlive(child)).toBe(true)
      expect(isFree(data)).toBe(false)
      quit(shell.pid)
      await shell.exited
      // No waiting: the server's own watch for a lost parent takes a second.
      expect(isAlive(child)).toBe(false)
      expect(isFree(data)).toBe(true)
    }, 90_000)

    for (const [name, signal] of [
      ['SIGTERM', 15],
      ['SIGKILL', 9],
    ] as const) {
      test(`leaves no server once the app is ended by ${name}`, async () => {
        const { home, data, port } = setUp()
        const shell = launch(home)
        await until('the app server', async () => (await answers(port)) || undefined)
        shell.kill(signal)
        await shell.exited
        await until('the server to stop', async () => ((await answers(port)) ? undefined : true))
        await until('the lock to be released', async () => isFree(data) || undefined)
      }, 90_000)
    }

    test('says that another server holds the data folder, and leaves it alone', async () => {
      const { home, data } = setUp()
      const other = serve(data, freePort())
      await until('the other server', async () => (await answers(other.port)) || undefined)
      const shell = launch(home)
      const reader = shell.stderr.getReader()
      let said = ''
      await until('the message', async () => {
        said += new TextDecoder().decode((await reader.read()).value)
        return said.includes('Another Job Applier server is already using') || undefined
      })
      shell.kill(9)
      expect(await answers(other.port)).toBe(true)
    }, 90_000)

    test('leaves the data of a newer version as it is, and says so', async () => {
      const { home, data, port } = setUp()
      const before = newerData(data)
      const shell = launch(home)
      const reader = shell.stderr.getReader()
      let said = ''
      await until('the message', async () => {
        said += new TextDecoder().decode((await reader.read()).value)
        return said.includes('last used by a newer Job Applier') || undefined
      })
      expect(await answers(port)).toBe(false)
      shell.kill(9)
      await shell.exited
      expect(readFileSync(join(data, 'pikku.db')).equals(before)).toBe(true)
      expect(existsSync(join(data, 'backups'))).toBe(false)
    }, 90_000)
  })
})
