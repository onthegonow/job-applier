// What one flow of `bun run flows` runs on: a home folder and a data folder of its own, an address
// of its own, and the real server between them. See `../../flows/runner.ts`.
import assert from 'node:assert/strict'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { sql } from 'kysely'
import type { Access } from '../../flows/assistant.js'
import { chatGptApp, claudeApp } from '../../../src/providers/adapters/apps.js'
import { pluginId } from '../../../src/providers/adapters/plugin-files.js'
import { liveServer } from './live-app.js'
import { migratedFile, openDatabase, syntheticFiles } from './synthetic.js'
import { filledDatabase } from './workspace.js'

const temporary = realpathSync(tmpdir())
const logs = fileURLToPath(new URL('../../../../../.pikku-runtime/flows', import.meta.url))
// Shared with the unit tests: the migrated and the filled database, which take long to build.
process.env.JOB_APPLIER_TEST_CACHE ??= join(temporary, 'job-applier-test-cache')

/** Where somebody's real app answers: the tracker, and the installed Mac apps. */
const realPorts = ['7104', '7204', '7205']

/** Throws unless this is an address on this Mac that no real app has. */
export function guardAddress(address: string) {
  const { protocol, hostname, port } = new URL(address)
  if (protocol !== 'http:' || hostname !== '127.0.0.1' || !port || realPorts.includes(port))
    throw new Error(`Refused: ${address} is not the address of a flow’s own app.`)
}
/** Throws unless this path is inside the temporary folder. A real data folder never is. */
export function guardFolder(folder: string) {
  const real = existsSync(folder) ? realpathSync(folder) : resolve(folder)
  if (!real.startsWith(temporary + sep))
    throw new Error(`Refused: ${folder} is not a temporary folder.`)
}

/** A file the app wrote for the person, such as an exported PDF, as text. */
export function writtenText(path: string) {
  guardFolder(path)
  return readFileSync(path, 'utf8')
}

/** A request that can only reach a flow's own app. */
export const guardedFetch = async (request: Request) => {
  guardAddress(request.url)
  return fetch(request, { redirect: 'error' })
}

const freePort = () =>
  new Promise<number>((found, failed) => {
    const server = createServer().on('error', failed)
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as { port: number }
      server.close(() => found(port))
    })
  })

export type Folders = Awaited<ReturnType<typeof flowFolders>>

/** The temporary folders of one flow, before its server starts. */
export async function flowFolders(name: string, data: 'empty' | 'filled') {
  const base = realpathSync(mkdtempSync(join(temporary, `job-applier-flow-${name}-`)))
  const at = (path: string) => join(base, path)
  const [home, root] = [at('home'), at('app')]
  for (const folder of [home, at('tmp'), at('settings'), at('Claude.app'), at('browser')])
    mkdirSync(folder, { recursive: true })
  mkdirSync(join(root, 'local'), { recursive: true })
  const file = join(root, 'data/pikku.db')
  if (data === 'filled') {
    syntheticFiles(root)
    await filledDatabase(file)
    // This tracker's main thread is in the same assistant.
    writeFileSync(join(root, 'local/settings.json'), JSON.stringify({ provider: claudeApp.id }))
  } else await migratedFile(file)
  const put = (path: string, text: string) => {
    mkdirSync(dirname(at(path)), { recursive: true })
    writeFileSync(at(path), text)
    return at(path)
  }
  // Both assistants and a browser look installed. None of them can start: these are not programs.
  const chatGpt = at('no-program')
  writeFileSync(chatGpt, '')
  writeFileSync(
    at('settings/settings.json'),
    JSON.stringify({ enabledPlugins: { [pluginId]: true } }),
  )
  return {
    base,
    home,
    root,
    /** Opens the database. Only for what `prepare` adds before the server starts. */
    database: () => openDatabase(file),
    /** More variables for the server, or other values for the ones below. */
    env: {
      [chatGptApp.override]: chatGpt,
      [claudeApp.override]: at('Claude.app'),
      CLAUDE_CONFIG_DIR: at('settings'),
      JOB_APPLIER_CLAUDE_BIN: at('no-program'),
      JOB_APPLIER_BROWSER_BIN: at('browser'),
      CODEX_HOME: at('settings'),
    } as Record<string, string>,
    /** Stand-in programs the server may start. Everything else is refused. */
    programs: [] as string[],
    /** Writes a file, such as `app/local/profile.json` in the data folder, and gives its path. */
    put,
    /** The text of a file, by the same kind of path, or null while it is not there. */
    file: (path: string) => (existsSync(at(path)) ? readFileSync(at(path), 'utf8') : null),
    /** Writes a program of a few lines of JavaScript and lets the server start it. */
    program(file: string, code: string) {
      const path = put(file, `#!${process.execPath} --no-env-file\n${code}`)
      chmodSync(path, 0o700)
      this.programs.push(path)
      return path
    },
    remove: () => rmSync(base, { recursive: true, force: true }),
  }
}

/** Starts the real server on these folders. */
export async function flowApp({ base, home, root, env, programs }: Folders) {
  const server = liveServer(root)
  // Nothing the server is told to use or start is somebody's own. Only Bun itself is, which may
  // run a script that the app names, such as the one that makes a PDF.
  for (const path of [...programs, ...Object.values(env)])
    if (path.startsWith('/') && path !== process.execPath) guardFolder(path)
  for (let tries = 1; ; tries++) {
    const port = await freePort()
    // The app tells its assistant this address. Without it, that would be the real tracker's.
    const origin = `http://127.0.0.1:${port}`
    guardAddress(origin)
    guardFolder(root)
    try {
      await server.start({
        PATH: '/usr/bin:/bin',
        PIKKU_CONTENT_SIGNING_KEY: 'synthetic-test-signing-key-of-32-bytes',
        LIVE_SERVER_PAUSE_MS: '100',
        ...env,
        HOME: home,
        TMPDIR: join(base, 'tmp'),
        LIVE_SERVER_PROGRAMS: JSON.stringify(programs),
        API_PORT: String(port),
        FRONTEND_URL: origin,
      })
    } catch (error) {
      await server.kill()
      // Another program took the port in between.
      if (tries < 3 && /EADDRINUSE|port \d+ in use/i.test(server.output())) continue
      throw error
    }
    try {
      assert.equal(server.origin(), origin)
      // Read as the plugin reads it, so a wrong address in it is found before anybody calls it.
      const file = join(root, 'local/assistant-access.json')
      const access = JSON.parse(readFileSync(file, 'utf8')) as Access
      guardAddress(access.url)
      assert.equal(new URL(access.url).origin, origin, 'The assistant was given another address.')
      return { ...server, origin, access }
    } catch (error) {
      await server.kill()
      throw error
    }
  }
}

const logFile = (name: string) => join(logs, name + '.log')
/** Keeps what happened in a failed flow, and says where. */
export function keepLog(name: string, text: string) {
  const file = logFile(name)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, text)
  return file
}
/** A flow that starts has no log of an earlier failure. */
export const dropLog = (name: string) => rmSync(logFile(name), { force: true })

/** The database's own files are closed before the server opens them. */
export async function seed(
  folders: Folders,
  fill: (db: ReturnType<Folders['database']>) => Promise<unknown>,
) {
  const db = folders.database()
  try {
    await sql`pragma busy_timeout=5000`.execute(db)
    await fill(db)
  } finally {
    await db.destroy()
  }
}
