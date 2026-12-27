// The release candidate without its window, for `rc:refresh --fast`: the server program that the app
// would carry, built here and started on the same data and port. See docs/mac-release.md.
import { spawn, spawnSync, type SpawnOptions, type SpawnSyncOptions } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import {
  constants,
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  openSync,
  closeSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join } from 'node:path'
import { carriedFiles } from '../packages/functions/src/providers/adapters/plugin-files.ts'
import { run } from './release/build.ts'
import { channels } from './release/channel.ts'

/** Where one release candidate is: in the person's home folder, or in a trial's own. */
export type Place = { home: string; port: number }
const own = ({ home }: Place) => join(home, 'Library/Application Support', channels.rc.name)
export const dataFolder = (place: Place) => join(own(place), 'Data')
/** Beside the data, so emptying one leaves the other. */
const folder = (place: Place) => join(own(place), 'Server')
const program = (place: Place) => join(folder(place), 'pikku-server')
const logName = 'server-rc.log'

/**
 * The files the installed window is made from. When one of them changed, the window has to be built
 * again, and how it starts the server may differ from `startServer`.
 */
export const native = (files: string[]) =>
  files.filter((file) =>
    /^apps\/app\/(src-tauri\/|recovery\/|src\/recovery\/|vite\.recovery\.config\.ts$)/.test(file),
  )

/** The processes of the running server. A chat's plugin runs on the same program, with arguments. */
export function serverProcesses(place: Place) {
  return run('/bin/ps', ['-axww', '-o', 'pid=,command='])
    .split('\n')
    .map((line) => /^\s*(\d+) (.*)$/.exec(line))
    .filter((found) => found?.[2] === program(place))
    .map((found) => Number(found![1]))
}

/** The commit of the server that runs now, or null when none does. */
export function servedCommit(place: Place) {
  const file = join(folder(place), 'build-commit')
  return serverProcesses(place).length && existsSync(file)
    ? readFileSync(file, 'utf8').trim()
    : null
}

/** What the app gives its server is not passed on from this shell: it could name other data. */
const cleanEnv = () =>
  Object.fromEntries(
    Object.entries(process.env).filter(
      ([name]) => !/^(JOB_APPLIER_|PIKKU_|BETTER_AUTH_|(FRONTEND_URL|PORT|HOST)$)/.test(name),
    ),
  )

/** Builds the server of this checkout, with the steps of the full build up to the window. */
export function buildServer() {
  for (const args of [
    ['install', '--frozen-lockfile'],
    ['--bun', 'node_modules/.bin/pikku', 'db', 'codegen'],
    ['scripts/package-mac.mjs', '--server'],
  ]) {
    const { status, stdout, stderr } = spawnSync(process.execPath, args, {
      encoding: 'utf8',
      env: cleanEnv(),
      maxBuffer: 64 * 1024 * 1024,
    })
    if (status !== 0) throw new Error(`bun ${args.join(' ')} failed.\n${stdout}${stderr}`)
  }
}

/** Puts the server just built beside the data. The server must not be running. */
export function placeServer(place: Place, commit: string) {
  const next = folder(place) + '.next'
  rmSync(next, { recursive: true, force: true })
  mkdirSync(next, { recursive: true })
  const clone = constants.COPYFILE_FICLONE
  copyFileSync('.deploy/standalone/root-dist/root', join(next, 'pikku-server'), clone)
  cpSync('db/sqlite', join(next, 'db/sqlite'), { recursive: true })
  // The assistants' plugins. The program finds them beside itself.
  for (const file of carriedFiles) {
    mkdirSync(dirname(join(next, file)), { recursive: true })
    copyFileSync(file, join(next, file))
  }
  writeFileSync(join(next, 'build-commit'), commit + '\n')
  // A chat's plugin may still run on the old program: it keeps the file it has open.
  rmSync(folder(place), { recursive: true, force: true })
  renameSync(next, folder(place))
}

/** As `secrets` in settings.rs: made once and kept with the data. */
function secrets(data: string) {
  const file = join(data, 'secrets.json')
  if (!existsSync(file)) {
    const key = () => randomBytes(32).toString('hex')
    const made = { BETTER_AUTH_SECRET: key(), PIKKU_CONTENT_SIGNING_KEY: key() }
    writeFileSync(file, JSON.stringify(made), { mode: 0o600, flag: 'wx' })
  }
  return JSON.parse(readFileSync(file, 'utf8')) as Record<string, string>
}

/**
 * Migrates the data and starts the server, as server.rs does with the same settings. The server
 * outlives this command. Gives a function that throws once it has ended.
 */
export function startServer(place: Place) {
  const data = dataFolder(place)
  mkdirSync(data, { recursive: true })
  const { TMPDIR = '/tmp', USER = '', LOGNAME = USER } = process.env
  const env = {
    PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
    HOME: place.home,
    TMPDIR,
    USER,
    LOGNAME,
    ...secrets(data),
    HOST: '127.0.0.1',
    PORT: String(place.port),
    FRONTEND_URL: `http://127.0.0.1:${place.port}`,
    PIKKU_DATA_DIR: data,
    JOB_APPLIER_ROOT: data,
    PIKKU_MIGRATIONS_DIR: join(folder(place), 'db/sqlite'),
    PIKKU_DATABASE_FILE: join(data, 'pikku.db'),
    JOB_APPLIER_LOG: logName,
  }
  const log = join(data, logName)
  const output = openSync(log, 'w', 0o600)
  try {
    const options: SpawnOptions = { cwd: data, env, stdio: ['ignore', output, output] }
    const migrated = spawnSync(program(place), ['db', 'migrate'], options as SpawnSyncOptions)
    if (migrated.status !== 0) throw new Error(`The database could not be prepared. See ${log}.`)
    const child = spawn(program(place), [], { ...options, detached: true })
    let ended = false
    child.once('error', () => (ended = true))
    child.once('exit', () => (ended = true))
    child.unref()
    return () => {
      if (ended) throw new Error(`The server stopped. See ${log}.`)
    }
  } finally {
    closeSync(output)
  }
}
