// Updates a real app from a real update server, and breaks each step on the way.
//
//   bun run test:update
//
// It builds two versions of the separate UpdateTest app from the last commit, which takes
// a while, and then runs them in temporary folders with made-up data. Set
// JOB_APPLIER_UPDATE_E2E_BUILD to the folder it names to use the same build again. On
// Linux it runs every test but the ones that need the swap itself.
//
// Quit nothing: it never uses port 7104, and checks that a tracker there is left alone.
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { randomBytes } from 'node:crypto'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { build, productName, reuse, versions, type Built } from './update-e2e/build.ts'

const mac = process.platform === 'darwin'
const wanted = process.env.JOB_APPLIER_UPDATE_E2E === '1'
/** Fixed, and never 7104: the address the app asks, the app's own, and the update server behind. */
const gatePort = 17_610
const appPort = 17_611
const updatesPort = 17_612
const root = join(import.meta.dirname, '..')

type State = {
  phase: string
  page: string
  problem: string | null
  latest: string | null
  ready: boolean
  installed: string
  off: string | null
  message: { code: string } | null
}
type Shell = Bun.Subprocess<'pipe', 'pipe', 'pipe'>
const temporary: string[] = []
const running = new Set<Shell>()
const disks: string[] = []
function folder() {
  // Tauri does not start from a path with a link in it, and macOS's temporary folder is one.
  const path = mkdtempSync(join(realpathSync(tmpdir()), 'job-applier-update-'))
  temporary.push(path)
  return path
}
const sh = (...command: string[]) => Bun.spawnSync(command).stdout.toString().trim()

async function until<T>(what: string, probe: () => Promise<T | false | undefined>, seconds = 60) {
  const last = Date.now() + seconds * 1000
  while (Date.now() < last) {
    const found = await probe().catch(() => undefined)
    if (found) return found
    await Bun.sleep(100)
  }
  throw new Error('Timed out waiting for ' + what)
}

/** The tracker someone may be using on this computer: its process, and its databases. */
function live() {
  const pid = sh('lsof', '-nP', '-iTCP:7104', '-sTCP:LISTEN', '-t')
  const open = pid ? sh('lsof', '-p', pid.split('\n')[0]!, '-Fn') : ''
  const files = open
    .split('\n')
    .map((line) => line.slice(1))
    .filter((path) => /\.db(-wal)?$/.test(path) && existsSync(path))
  return JSON.stringify({ pid, files: files.map((path) => [path, statSync(path).mtimeMs]) })
}

describe.skipIf(!wanted)('an update', () => {
  let built: Built
  let before = ''
  let server: ReturnType<typeof Bun.serve> | undefined
  /** The update server (apps/updates), built for this computer. */
  let updates = ''
  let updateServer: Bun.Subprocess | undefined
  /** What the update server does wrong in this test. */
  let trouble: (request: Request) => Response | undefined = () => undefined
  let asked: string[] = []

  beforeAll(() => {
    before = live()
    const earlier = process.env.JOB_APPLIER_UPDATE_E2E_BUILD
    built = earlier ? reuse(earlier) : build(gatePort)
    console.log(`JOB_APPLIER_UPDATE_E2E_BUILD=${dirname(built.archive)}`)
    const made = Bun.spawnSync(['bun', 'apps/updates/deploy/build.ts', '--host'], { cwd: root })
    if (made.exitCode !== 0) throw new Error('The update server did not build: ' + made.stderr)
    updates = join(root, 'apps/updates/.deploy/updates/updates')
  }, 45 * 60_000)

  afterEach(async () => {
    for (const shell of running) {
      shell.kill(9)
      await shell.exited
    }
    running.clear()
    // The app that replaced one of them has another process ID.
    Bun.spawnSync(['pkill', '-9', '-f', join(tmpdir(), 'job-applier-update-')])
    await server?.stop(true)
    updateServer?.kill(9)
    await updateServer?.exited
    trouble = () => undefined
    asked = []
    for (const disk of disks.splice(0)) sh('/usr/bin/hdiutil', 'detach', disk, '-force')
  })
  afterAll(() => {
    for (const path of temporary) rmSync(path, { recursive: true, force: true })
    if (wanted) expect(live()).toBe(before)
  })

  /** The real update server, on a folder of its own, offering the next version. */
  async function offer(signature = built.signature) {
    const store = folder()
    const image = join(store, 'image')
    writeFileSync(image, 'synthetic image')
    const address = `http://127.0.0.1:${gatePort}`
    const behind = `http://127.0.0.1:${updatesPort}`
    const env = {
      PATH: process.env.PATH ?? '',
      PIKKU_DATA_DIR: join(store, 'data'),
      PORT: String(updatesPort),
      // The app only downloads from the address it asked.
      UPDATES_ORIGIN: address,
      UPDATES_OWNER_TOKEN: randomBytes(32).toString('hex'),
      JOB_APPLIER_UPDATES_TOKEN: '',
      PIKKU_CONTENT_SIGNING_KEY: randomBytes(32).toString('base64'),
    }
    env.JOB_APPLIER_UPDATES_TOKEN = env.UPDATES_OWNER_TOKEN
    mkdirSync(env.PIKKU_DATA_DIR)
    const options = { env, stdout: 'ignore', stderr: 'ignore' } as const
    if (Bun.spawnSync([updates, 'db', 'migrate'], options).exitCode !== 0)
      throw new Error('The update server could not make its database')
    updateServer = Bun.spawn([updates], options)
    await until('the update server', async () => (await fetch(`${behind}/health`)).ok)
    server = Bun.serve({
      hostname: '127.0.0.1',
      port: gatePort,
      fetch: (request) => {
        const { pathname } = new URL(request.url)
        // Only what the app asks is counted, not the owner's part of this test.
        if (!/^\/(v1\/owner|upload)\//.test(pathname)) asked.push(pathname)
        // The server knows only the Mac.
        const url = request.url
          .replace(/updates\/\w+\/\w+\//, 'updates/darwin/aarch64/')
          .replace(address, behind)
        return trouble(request) ?? fetch(new Request(url, request))
      },
    })
    const names = join(store, 'names.json')
    /** The release scripts, in a program of their own: this process has to answer them. */
    const owner = async (...words: string[]) => {
      const script = join(root, 'scripts/update-e2e/offer.ts')
      const ran = Bun.spawn(['bun', script, address, names, ...words], { env, stderr: 'pipe' })
      const [said, problem] = await Promise.all([ran.stdout.text(), ran.stderr.text()])
      if ((await ran.exited) !== 0) throw new Error('The owner was refused: ' + problem)
      return said.trim()
    }
    const code = await owner('release', versions.next, signature, built.archive, image)
    return { code, off: () => owner('off') }
  }

  /** Installs the old version in a folder of its own and opens it on made-up data. */
  function open(options: {
    code: string
    app?: string
    data?: string
    env?: Record<string, string>
  }) {
    const place = folder()
    const app = options.app ?? join(place, `${productName}.app`)
    if (!options.app) {
      if (mac) sh('/usr/bin/ditto', built.app, app)
      else cpSync(built.app, app, { recursive: true })
    }
    const data = options.data ?? join(place, 'data')
    if (!options.data) {
      mkdirSync(data)
      const db = new Database(join(data, 'pikku.db'))
      db.run('CREATE TABLE synthetic_person (name TEXT)')
      db.run("INSERT INTO synthetic_person VALUES ('Robin Example')")
      db.close()
    }
    const home = join(place, 'home')
    mkdirSync(home)
    // Nothing is inherited, so no setting from this shell can point the app at real data.
    const display = mac ? {} : pick('DISPLAY', 'DBUS_SESSION_BUS_ADDRESS', 'XAUTHORITY')
    const shell: Shell = Bun.spawn([built.executable(app)], {
      env: {
        PATH: '/usr/bin:/bin',
        HOME: home,
        ...display,
        JOB_APPLIER_TEST_NO_WINDOW: '1',
        JOB_APPLIER_UPDATETEST_INVITE: options.code,
        JOB_APPLIER_ROOT: data,
        PIKKU_DATA_DIR: data,
        JOB_APPLIER_PORT: String(appPort),
        ...options.env,
      },
      stdin: 'pipe',
      stdout: 'pipe',
      stderr: 'pipe',
    })
    running.add(shell)
    let said = ''
    const listen = async (stream: ReadableStream<Uint8Array>) => {
      const decoder = new TextDecoder()
      for await (const chunk of stream) said += decoder.decode(chunk, { stream: true })
    }
    void listen(shell.stdout)
    void listen(shell.stderr)
    const tell = (command: string) => {
      shell.stdin.write(command + '\n')
      void shell.stdin.flush()
    }
    const state = async () => {
      const seen = said.length
      tell('state')
      const line = await until(
        'an answer',
        async () => {
          const last = said.slice(seen).match(/update-state (\{.*\})\n/)
          return last?.[1]
        },
        10,
      )
      return JSON.parse(line) as State
    }
    const reaches = (what: string, wanted: (state: State) => boolean, seconds = 60) =>
      until(
        what,
        async () => {
          const now = await state()
          return wanted(now) && now
        },
        seconds,
      ).catch((error: Error) => {
        throw new Error(`${error.message}\n${said.slice(-3000)}`)
      })
    const lines = (name: string) =>
      existsSync(join(data, name)) ? readFileSync(join(data, name), 'utf8').trim().split('\n') : []
    return {
      app,
      data,
      shell,
      tell,
      state,
      reaches,
      said: () => said,
      ready: () => reaches('the app', (now) => now.page === 'ready'),
      // Found, downloaded by itself and checked.
      found: () => reaches('the update', (now) => now.page === 'ready' && now.ready),
      go: (send: string) => writeFileSync(join(data, 'go-' + send), ''),
      sent: () => lines('sent.txt'),
      begun: () => lines('begun.txt'),
      server: () => Number(sh('lsof', '-nP', `-iTCP:${appPort}`, '-sTCP:LISTEN', '-t')),
    }
  }
  const pick = (...names: string[]) =>
    Object.fromEntries(
      names.flatMap((name) => (process.env[name] ? [[name, process.env[name]]] : [])),
    )

  async function post(path: string, body = {}) {
    const origin = `http://127.0.0.1:${appPort}`
    const response = await fetch(origin + path, {
      method: 'POST',
      headers: { Origin: origin, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
    if (!response.ok) throw new Error(`${path}: ${response.status}`)
    return (await response.json()) as Record<string, unknown>
  }

  function rows(data: string) {
    const db = new Database(join(data, 'pikku.db'), { readonly: true })
    try {
      return {
        people: db.query('SELECT name FROM synthetic_person').values().flat(),
        next: db.query("SELECT 1 FROM sqlite_master WHERE name = 'update_test'").values().length,
      }
    } finally {
      db.close()
    }
  }

  /** Two messages: the first has begun, the second still waits. */
  async function sending(app: ReturnType<typeof open>, name: string) {
    await post('/editor/update-test', { send: name })
    await until('the first message to begin', async () => app.begun().includes(`${name}-1`))
  }

  /** The old version runs, nothing holds work back, and both messages went out once. */
  async function carriesOn(app: ReturnType<typeof open>, name: string) {
    await app.ready()
    expect((await post('/editor/updates')).installed).toBe(versions.old)
    await until('work to go on', async () => (await post('/editor/pause')).update === false)
    app.go(`${name}-1`)
    app.go(`${name}-2`)
    await until('both messages', async () => app.sent().length === 2, 90)
    await Bun.sleep(500)
    expect(app.sent()).toEqual([`${name}-1`, `${name}-2`])
    expect(app.begun()).toEqual([`${name}-1`, `${name}-2`])
    expect(rows(app.data)).toEqual({ people: ['Robin Example'], next: 0 })
  }

  test.skipIf(!mac)(
    'waits for a message, installs, migrates and sends the next one once',
    async () => {
      const { code } = await offer()
      const app = open({ code })
      await app.found()
      await sending(app, 'a')
      app.go('a-2')
      app.tell('install')
      await app.reaches('the wait', (now) => now.phase === 'waiting')
      await Bun.sleep(3000)
      // The install downloads nothing again, and the second message has not begun.
      expect(asked.filter((path) => path.includes('/releases/'))).toHaveLength(1)
      app.go('a-1')
      await until(
        'the new version',
        async () => {
          const { installed } = await post('/editor/updates')
          return installed === versions.next
        },
        180,
      )
      expect(
        sh(
          '/usr/bin/defaults',
          'read',
          join(app.app, 'Contents/Info'),
          'CFBundleShortVersionString',
        ),
      ).toBe(versions.next)
      await until('both messages', async () => app.sent().length === 2, 90)
      await Bun.sleep(500)
      expect(app.sent()).toEqual(['a-1', 'a-2'])
      expect(await post('/editor/pause')).toEqual({ person: false, update: false })
      expect(rows(app.data)).toEqual({ people: ['Robin Example'], next: 1 })
      const copies = readdirSync(join(app.data, 'backups'))
      expect(copies.filter((name) => name.startsWith(`before-${versions.next}-`))).toHaveLength(1)
    },
    300_000,
  )

  test.skipIf(!mac)(
    'replaces a version whose server cannot start',
    async () => {
      const { code } = await offer()
      const app = open({ code, env: { PIKKU_DATABASE_FILE: damaged() } })
      const failed = await app.reaches(
        'the failure',
        (now) => now.page === 'failed' && now.ready,
      )
      expect(failed.message?.code).toBe('MIGRATION_FAILED')
      app.tell('install')
      const plist = join(app.app, 'Contents/Info')
      await until(
        'the new version',
        async () =>
          sh('/usr/bin/defaults', 'read', plist, 'CFBundleShortVersionString') === versions.next,
        120,
      )
    },
    240_000,
  )

  function damaged() {
    const file = join(folder(), 'pikku.db')
    writeFileSync(file, 'this is not a database, however long it goes on. '.repeat(100))
    return file
  }

  test('a server that cannot start leaves the window able to find an update and to try again', async () => {
    const { code } = await offer()
    const app = open({ code, env: { PIKKU_DATABASE_FILE: damaged() } })
    const failed = await app.reaches(
      'the failure',
      (now) => now.page === 'failed' && now.latest !== null,
    )
    expect(failed.message?.code).toMatch(/^(MIGRATION|BACKUP)_FAILED$/)
    app.tell('retry')
    await app.reaches('the second try', (now) => now.page === 'starting' || now.page === 'failed')
    await app.reaches('the second failure', (now) => now.page === 'failed')
  }, 120_000)

  test('a download that breaks off installs nothing', async () => {
    const { code } = await offer()
    trouble = (request) => {
      if (!request.url.includes('/releases/')) return undefined
      let part = 0
      const body = new ReadableStream({
        pull(controller) {
          if (part++ < 3) controller.enqueue(new Uint8Array(1000))
          else controller.error(new Error('Synthetic lost connection'))
        },
      })
      return new Response(body, { headers: { 'Content-Length': '1000000' } })
    }
    const app = open({ code })
    await app.ready()
    await app.reaches('the problem', (now) => now.phase === 'idle' && now.problem === 'download')
    app.tell('install')
    await sending(app, 'b')
    await carriesOn(app, 'b')
  }, 120_000)

  test.each(['signatureByOther', 'signatureForOther'] as const)(
    'an update with a wrong signature is refused (%s)',
    async (wrong) => {
      const { code } = await offer(built[wrong])
      const app = open({ code })
      await app.ready()
      const server = app.server()
      await app.reaches('the refusal', (now) => now.phase === 'idle' && now.problem === 'signature')
      app.tell('install')
      await Bun.sleep(1000)
      // The server never had to make way.
      expect(app.server()).toBe(server)
      await sending(app, 'c')
      await carriesOn(app, 'c')
    },
    120_000,
  )

  test('an update that names another address is refused, and the code does not go there', async () => {
    const { code } = await offer()
    const elsewhere: string[] = []
    const other = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch: (request) => (elsewhere.push(request.url), new Response('x')),
    })
    trouble = (request) =>
      request.url.includes('/updates/')
        ? Response.json({
            version: versions.next,
            url: `http://127.0.0.1:${other.port}/app.tar.gz`,
            signature: built.signature,
          })
        : undefined
    const app = open({ code })
    const now = await app.reaches('the refusal', (state) => state.problem !== null)
    expect(now).toMatchObject({ problem: 'signature', latest: null })
    app.tell('install')
    await Bun.sleep(1000)
    expect(elsewhere).toEqual([])
    await other.stop(true)
  }, 120_000)

  test('an invite that is wrong or off is said, and the app keeps running', async () => {
    const { code, off } = await offer()
    await off()
    const app = open({ code })
    const now = await app.reaches(
      'the answer',
      (state) => state.page === 'ready' && state.problem !== null,
    )
    expect(now).toMatchObject({ problem: 'invite-refused', latest: null })
    expect((await post('/editor/updates')).latest).toBe(null)
  }, 120_000)

  test('being offline is said and nothing else happens', async () => {
    const app = open({ code: 'k7q2m9x4b8n3v6c5z5t0' })
    const now = await app.reaches(
      'the answer',
      (state) => state.page === 'ready' && state.problem !== null,
    )
    expect(now).toMatchObject({ problem: 'offline', latest: null, phase: 'idle' })
  }, 120_000)

  test('a preview copy never asks for an update', async () => {
    const { code } = await offer()
    const app = open({ code, env: { JOB_APPLIER_PREVIEW: '1' } })
    await app.reaches('the app', (now) => now.off === 'preview')
    app.tell('check')
    app.tell('install')
    await Bun.sleep(3000)
    expect(asked).toEqual([])
    expect((await app.state()).phase).toBe('idle')
  }, 120_000)

  test('unsaved changes hold the update back', async () => {
    const { code } = await offer()
    const app = open({ code })
    await app.found()
    app.tell('unsaved')
    app.tell('install')
    await app.reaches('the wait', (now) => now.phase === 'waiting')
    await Bun.sleep(3000)
    expect((await app.state()).phase).toBe('waiting')
    expect(asked.filter((path) => path.includes('/releases/'))).toHaveLength(1)
  }, 120_000)

  test('a server that does not stop is not forced, and the update is given up', async () => {
    const { code } = await offer()
    const app = open({ code })
    await app.found()
    // Only steps are waited for. The server itself waits for an open request before it ends.
    const slow = post('/editor/update-test', { send: 'slow' }).catch(() => null)
    await until('the slow request', async () => app.begun().includes('slow'))
    const server = app.server()
    app.tell('install')
    await app.reaches('the stop', (now) => now.phase === 'stopping')
    await app.reaches('giving up', (now) => now.phase === 'idle' && now.problem === 'stop')
    // Still the old process, and still alive.
    process.kill(server, 0)
    app.go('slow')
    await slow
    await app.ready()
    expect(app.server()).not.toBe(server)
    writeFileSync(join(app.data, 'begun.txt'), '')
    await sending(app, 'd')
    app.go('d-1')
    app.go('d-2')
    await until('both messages', async () => app.sent().length === 2)
    expect(app.sent()).toEqual(['d-1', 'd-2'])
  }, 180_000)

  test('losing power while an update waits loses nothing and sends nothing twice', async () => {
    const { code } = await offer()
    const app = open({ code })
    await app.found()
    await sending(app, 'e')
    app.tell('install')
    await app.reaches('the wait', (now) => now.phase === 'waiting')
    // The first message goes out, the second is held, and then everything stops.
    app.go('e-1')
    app.go('e-2')
    await until('the first message', async () => app.sent().length === 1)
    const server = app.server()
    app.shell.kill(9)
    if (server) process.kill(server, 'SIGKILL')
    await app.shell.exited
    running.delete(app.shell)

    await server_gone()
    const again = open({ code, app: app.app, data: app.data })
    await again.ready()
    await until('the second message', async () => again.sent().length === 2, 90)
    await Bun.sleep(500)
    expect(again.sent()).toEqual(['e-1', 'e-2'])
  }, 180_000)
  const server_gone = () =>
    until(
      'the port',
      async () => !(await fetch(`http://127.0.0.1:${appPort}/app`).catch(() => null)) || undefined,
    )

  // Linux cannot swap an app, so there this is what every failed swap must look like.
  test.skipIf(mac)(
    'a swap that fails brings the old server back and work goes on',
    async () => {
      const { code } = await offer()
      const app = open({ code })
      await app.found()
      const server = app.server()
      app.tell('install')
      await app.reaches(
        'the failure',
        (now) => now.phase === 'idle' && now.problem === 'install',
        120,
      )
      await app.ready()
      expect(app.server()).not.toBe(server)
      await sending(app, 'f')
      await carriesOn(app, 'f')
    },
    180_000,
  )

  describe.skipIf(!mac)('on a disk of its own', () => {
    function disk(size: string, from?: string) {
      const image = join(folder(), 'disk.dmg')
      const what = from ? ['-srcfolder', from, '-format', 'UDZO'] : ['-size', size, '-fs', 'APFS']
      sh('/usr/bin/hdiutil', 'create', '-quiet', '-volname', 'UpdateTest', ...what, image)
      const mount = join(folder(), 'mount')
      sh('/usr/bin/hdiutil', 'attach', image, '-nobrowse', '-quiet', '-mountpoint', mount)
      disks.push(mount)
      return mount
    }

    test('an app opened from its disk image does not update', async () => {
      const { code } = await offer()
      const app = open({
        code,
        app: join(disk('', dirname(built.app)), `${productName}.app`),
        data: emptyData(),
      })
      await app.reaches('the reason', (now) => now.off === 'move-to-applications')
      expect(asked).toEqual([])
    }, 180_000)

    test('a full disk stops the update before the swap', async () => {
      const { code } = await offer()
      const data = join(disk('300m'), 'data')
      mkdirSync(data)
      const db = new Database(join(data, 'pikku.db'))
      db.run('CREATE TABLE synthetic_person (name TEXT)')
      db.close()
      const app = open({ code, data })
      await app.ready()
      await app.reaches('the reason', (now) => now.phase === 'idle' && now.problem === 'disk')
      expect((await post('/editor/updates')).installed).toBe(versions.old)
    }, 180_000)
  })
  function emptyData() {
    const data = folder()
    new Database(join(data, 'pikku.db')).close()
    return data
  }
})
