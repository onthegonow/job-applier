// The hot-reloading app on real data: `bun run dev:live` on the installed app's own data,
// `bun run dev:copy` on a private preview copy, and `bun run dev:copy --onboarding` on the empty
// folder of a new person. See "Run locally" in the README.
//
// Vite serves the pages and reloads them itself. A saved backend file restarts the API server,
// after Pikku has generated again if the edit changed more than the inside of a function.
//
// `pikku dev` and `pikku watch` are not used for this. In this project their watchers and the
// emails build set each other off, so a pass never ends and a save is never applied. Pikku's
// in-process reload also keeps the old copy of an edited helper in the functions that import
// it, and cannot run in a preview copy, where starting a program is refused.
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  symlinkSync,
  watch,
  writeFileSync,
} from 'node:fs'
import { createServer } from 'node:net'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { migrate, pendingMigrations } from '@pikku/migrator-sql'
import { SqliteMigrationExecutor, loadSqliteRuntime } from '@pikku/migrator-sql/sqlite'
import { lockDataFolder } from '../packages/functions/src/lib/data-lock.js'
import {
  onboardingAssistant,
  onboardingFiles,
  onboardingThread,
} from '../packages/functions/src/providers/adapters/onboarding-test.js'
import { previewData } from './preview-data.js'

const checkout = fileURLToPath(new URL('..', import.meta.url))
const scratch = join(checkout, '.pikku-runtime')
const installed = join(homedir(), 'Library/Application Support/Job Applier/Data')
const migrations = join(checkout, 'db/sqlite')
/** The exit code of `config.ts` when another server holds the data folder. */
const inUse = 75
/** `bun run dev` and the older tracker use these. */
const reserved = new Set([3000, 7104])

/** A free loopback port: `preferred` when it can be had, else one the system picks. */
export function freePort(preferred = 0, taken: number[] = []): Promise<number> {
  return new Promise((done, failed) => {
    const probe = createServer()
    probe.once('error', (error) => (preferred ? done(freePort(0, taken)) : failed(error)))
    probe.listen(preferred, '127.0.0.1', () => {
      const { port } = probe.address() as { port: number }
      const usable = !reserved.has(port) && !taken.includes(port)
      probe.close(() => done(usable ? port : freePort(0, taken)))
    })
  })
}

/**
 * What the Mac app does before it serves (`prepare.rs`), in one process that holds the data
 * folder's lock throughout: a safety copy, then the pending migrations. With `backup`, the
 * first start of a day is copied too.
 */
async function prepare(data: string, backup: boolean) {
  process.umask(0o077)
  await lockDataFolder(data).catch((error: Error) => {
    console.error(error.message)
    process.exit(inUse)
  })
  const db = (await loadSqliteRuntime()).open(join(data, 'pikku.db'))
  const copy = (name: string) => {
    const file = join(data, 'backups', name + '.db')
    if (!backup || existsSync(file)) return
    mkdirSync(join(data, 'backups'), { recursive: true })
    rmSync(file + '.part', { force: true })
    db.exec(`vacuum into '${(file + '.part').replaceAll("'", "''")}'`)
    renameSync(file + '.part', file)
    console.log('Safety copy: ' + file)
  }
  try {
    const day = 'dev-' + new Date().toLocaleDateString('sv')
    copy(day)
    const executor = new SqliteMigrationExecutor(db)
    await executor.ensureTrackingTable()
    const [next] = pendingMigrations(migrations, await executor.getApplied())
    if (!next) return
    copy(`${day}-before-${basename(next, '.sql')}`)
    // Never `allowDestructive`: Pikku then refuses a migration that drops data.
    const { applied } = await migrate(executor, migrations)
    console.log('Migrations applied: ' + applied.join(', '))
  } finally {
    db.close()
  }
}

type Settings = {
  data: string
  env: Record<string, string>
  live: boolean
  onboarding?: boolean
}

function liveSettings(folder: string): Settings {
  const data = resolve(folder)
  const secrets = join(data, 'secrets.json')
  for (const file of [join(data, 'pikku.db'), secrets])
    if (!existsSync(file))
      throw new Error(`There is no ${file}. Open the installed Job Applier once, then quit it.`)
  return {
    data,
    live: true,
    env: {
      ...(JSON.parse(readFileSync(secrets, 'utf8')) as Record<string, string>),
      JOB_APPLIER_ROOT: data,
      PIKKU_DATA_DIR: data,
      JOB_APPLIER_RUNTIME_DB: join(data, 'pikku.db'),
    },
  }
}

async function copySettings(from: string | undefined, fresh: boolean): Promise<Settings> {
  // Outside every checkout, which preview:data requires, and one for each worktree.
  const to = join(homedir(), 'Library/Caches/job-applier-dev', basename(resolve(checkout)))
  const file = join(to, 'preview.env')
  if (from || fresh || !existsSync(file)) {
    const source = resolve(from ?? installed)
    const packaged = join(source, 'pikku.db')
    await previewData(source, to, existsSync(packaged) ? packaged : undefined)
    console.log(`Copied ${source} to ${to}`)
  } else console.log(`Using the copy in ${to}. Add --fresh to make it again.`)
  const env = Object.fromEntries(
    [...readFileSync(file, 'utf8').matchAll(/^(\w+)=(.*)$/gm)].map(([, name, value]) => [
      name!,
      value!.replace(/^'(.*)'$/, '$1').replaceAll("'\\''", "'"),
    ]),
  )
  // Only the packaged server is given this. It then makes links without the /api that Vite needs.
  delete env.PIKKU_DATABASE_FILE
  return { data: join(to, 'data'), env, live: false }
}

/** What Pikku generates from: the inspected code, without what an edit inside a function moves. */
const contract = (state: string) =>
  readFileSync(state, 'utf8').replace(
    /"(?:body(?:Start|End)|implementationHash)":\s*(?:\d+|"\w*")/g,
    '',
  )

/** Whether a changed file is one a person writes. Generating must not set itself off. */
export const written = (file: string) =>
  !/(^|\/)(\.|(paraglide|dist|node_modules)(\/|$))|\.gen\.|\.test\.|~$/.test(file)

// The onboarding folder is not a preview copy. A preview refuses the plugin and starts no reading,
// so setup could not be tried in it. Nothing is copied into this folder instead: it has no job,
// mailbox or sign-in.

/** Only a folder with this file is ever used or removed here. */
const onboardingMarker = 'job-applier-onboarding-test.json'
const made = (folder: string) =>
  !!lstatSync(folder, { throwIfNoEntry: false })?.isDirectory() &&
  existsSync(join(folder, onboardingMarker))

/** One for each worktree, beside its preview copy. */
const onboardingFolder = (checkout: string) =>
  join(homedir(), 'Library/Caches/job-applier-dev', basename(checkout) + '-onboarding')

/** Makes the folder, unless a test is already under way in it. */
export function startOnboarding(folder: string) {
  if (made(folder)) return false
  if (lstatSync(folder, { throwIfNoEntry: false }))
    throw new Error(`${folder} was not made by this command, so it is left alone.`)
  process.umask(0o077)
  const put = (path: string, value: unknown) => {
    const file = join(folder, path)
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value, null, 2))
  }
  put(onboardingMarker, { madeBy: 'dev:copy --onboarding' })
  const key = () => randomBytes(32).toString('base64')
  put('secrets.json', { BETTER_AUTH_SECRET: key(), PIKKU_CONTENT_SIGNING_KEY: key() })
  // The plugin is written for the data folder that this names.
  process.env.JOB_APPLIER_ROOT = folder
  for (const [name, text] of Object.entries(onboardingFiles(folder))) put(name, text)
  return true
}

/** What the server is given, so that it sees this folder and can change no assistant's settings. */
function onboardingEnv(folder: string): Record<string, string> {
  return {
    ...(JSON.parse(readFileSync(join(folder, 'secrets.json'), 'utf8')) as Record<string, string>),
    JOB_APPLIER_ROOT: folder,
    PIKKU_DATA_DIR: folder,
    JOB_APPLIER_RUNTIME_DB: join(folder, 'pikku.db'),
    ...onboardingAssistant(folder),
  }
}

/** What a test thread needs. */
const onboardingNotes = (folder: string, app: string) => ({
  app,
  accessFile: join(folder, 'local/assistant-access.json'),
  startThread: onboardingThread(folder),
  say: 'Make this chat my main Job Applier thread. Then help me set up Job Applier.',
  cleanUp: 'bun run dev:copy --onboarding --done',
})

/** Removes the folder. The test thread's binding is a row in its database, so it goes with it. */
export async function endOnboarding(folder: string) {
  if (!lstatSync(folder, { throwIfNoEntry: false })) return false
  if (!made(folder)) throw new Error(`${folder} was not made by this command, so it is left alone.`)
  await lockDataFolder(folder).catch(() => {
    throw new Error(
      'The onboarding test is still running. Stop it with Ctrl-C, then run this again.',
    )
  })
  rmSync(folder, { recursive: true, force: true })
  return true
}

const onboardingFile = join(scratch, 'dev-onboarding.json')

async function onboardingSettings(fresh: boolean): Promise<Settings> {
  const data = onboardingFolder(resolve(checkout))
  if (fresh) {
    // In a process of its own: one process can hold one folder's lock, and this one needs another.
    const args = ['--no-env-file', fileURLToPath(import.meta.url), 'copy', '--onboarding', '--done']
    if (spawnSync(process.execPath, args, { stdio: 'inherit' }).status) process.exit(1)
  }
  console.log(
    startOnboarding(data)
      ? `A new person's empty folder: ${data}`
      : `Going on in ${data}. Add --fresh to start setup again.`,
  )
  return { data, env: onboardingEnv(data), live: false, onboarding: true }
}

async function serve({ data, env, live, onboarding }: Settings) {
  // Generation must not see the data settings: a preview refuses the programs it starts.
  const clean = Object.fromEntries(
    Object.entries(process.env).filter(
      ([name]) =>
        !/^(JOB_APPLIER_|PIKKU_|BETTER_AUTH_|VITE_|(FRONTEND_URL|DATABASE_URL|API_PORT|PORT|HOST)$)/.test(
          name,
        ),
    ),
  )
  const children = new Set<ChildProcess>()
  const address = join(scratch, live ? 'dev-live.url' : 'dev-copy.url')
  let stopping = false

  const run = (
    name: string,
    command: string[],
    more: { env?: object; cwd?: string; line?: (line: string) => void; quiet?: boolean } = {},
  ) => {
    const child = spawn(command[0]!, command.slice(1), {
      cwd: more.cwd ?? checkout,
      env: { ...clean, ...more.env },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    children.add(child)
    const held: string[] = []
    for (const stream of [child.stdout, child.stderr])
      createInterface(stream).on('line', (line) => {
        // The server lists every route at every start.
        if (line.trim() && !/^\s*- [A-Z]+ -> /.test(line)) {
          if (more.quiet) held.push(line)
          else console.log(`[${name}] ${line}`)
        }
        more.line?.(line)
      })
    const ended = new Promise<number | null>((done) => {
      child.once('error', (error) => {
        console.error(`[${name}] ${error.message}`)
        children.delete(child)
        done(null)
      })
      child.once('close', (code) => {
        children.delete(child)
        // A step that went well has nothing to say.
        if (code && !stopping) for (const line of held) console.error(`[${name}] ${line}`)
        done(code)
      })
    })
    return { child, ended }
  }
  const pikku = (...args: string[]) => [
    process.execPath,
    '--bun',
    'node_modules/.bin/pikku',
    ...args,
  ]
  const end = async ({ child, ended }: ReturnType<typeof run>) => {
    child.kill('SIGTERM')
    // pikku-allow-timer: Bound this owned child process. Its end clears the deadline.
    const force = setTimeout(() => child.kill('SIGKILL'), 10_000)
    await ended
    clearTimeout(force)
  }

  let server: ReturnType<typeof run> | undefined
  const stop = async (code: number, message?: string) => {
    if (stopping) return
    stopping = true
    if (message) console.error(message)
    rmSync(address, { force: true })
    if (onboarding) rmSync(onboardingFile, { force: true })
    const others = [...children].filter((child) => child !== server?.child)
    for (const child of others) child.kill('SIGTERM')
    if (server) await end(server)
    process.exit(code)
  }
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const)
    process.on(signal, () => void stop(0))

  const ready = async () => {
    const args = ['prepare', data, ...(live ? ['--backup'] : [])]
    const code = await run('data', [process.execPath, fileURLToPath(import.meta.url), ...args])
      .ended
    if (code === inUse)
      await stop(
        inUse,
        'Not started: another Job Applier is using this data. Quit the Job Applier app, or the other dev server, then run this again.',
      )
    return code === 0
  }
  mkdirSync(scratch, { recursive: true })
  await lockDataFolder(scratch).catch(() => {
    throw new Error(
      'Not started: this checkout already runs a dev server. Use one worktree for each.',
    )
  })
  // First of all, so a refusal is immediate and nothing is generated for it.
  if (!(await ready())) return stop(1, 'Not started: the data could not be prepared.')

  const app = await freePort(live ? 7204 : 0)
  const api = await freePort(live ? 7205 : 0, [app])
  const url = `http://127.0.0.1:${app}`
  const runtime = live ? join(scratch, 'live') : data
  mkdirSync(runtime, { recursive: true })
  if (live) {
    // The packaged server keeps its files here. Pikku's dev-only keys stay in the checkout.
    mkdirSync(join(data, 'content'), { recursive: true })
    rmSync(join(runtime, 'content'), { force: true })
    symlinkSync(join(data, 'content'), join(runtime, 'content'))
  }
  const state = join(scratch, live ? 'dev-live.json' : 'dev-copy.json')

  let vite: ReturnType<typeof run> | undefined
  let built: string | undefined
  let changed = true
  const finish = (...args: string[]) => run('pikku', pikku(...args), { quiet: true }).ended

  const atStart = readdirSync(migrations).join()
  const restart = async () => {
    // A migration still being written must not reach live data because a file was saved.
    if (live && readdirSync(migrations).join() !== atStart)
      return console.log(
        'Not restarted: db/sqlite has changed. Run dev:live again to apply it to your live data.',
      )
    // Read before the running server stops, and handed to the new one: a server in a preview
    // cannot start the program that reads the code.
    const read = async () => {
      const code = await finish('meta', 'functions', 'list', `--state-output=${state}`)
      return code === 0 ? contract(state) : undefined
    }
    let current = built === undefined ? undefined : await read()
    if (stopping || changed) return
    if (current === undefined || current !== built) {
      console.log('Generating…')
      built = undefined
      current = (await finish('all')) === 0 ? await read() : undefined
      if (stopping || changed) return
      if (!current) return console.error('Not restarted. Fix the error above and save again.')
      built = current
    }

    const old = server
    server = undefined
    if (old) await end(old)
    if (stopping || !(await ready())) return
    let listening = () => {}
    const up = new Promise<'up'>((done) => (listening = () => done('up')))
    const next = run(
      'api',
      pikku(
        'dev',
        '--backend=api',
        '--serve-only',
        '--no-watch',
        '--no-hmr',
        '--no-frontends',
        `--port=${api}`,
        `--state-input=${state}`,
      ),
      {
        env: { ...env, FRONTEND_URL: url, PIKKU_RUNTIME_DIR: runtime },
        line: (line) => line.includes('pikku: ready on http://') && listening(),
      },
    )
    server = next
    void next.ended.then((code) => {
      if (server !== next || stopping) return
      server = undefined
      if (code === inUse) return stop(inUse, 'Stopped: another Job Applier took this data.')
      console.error('The API server stopped. Fix the error above and save again.')
    })
    if ((await Promise.race([up, next.ended])) !== 'up' || stopping) return
    if (vite) return console.log('The API server restarted with your change.')
    vite = run('app', [join(checkout, 'node_modules/.bin/vite'), 'dev', '--port', String(app)], {
      cwd: join(checkout, 'apps/app'),
      env: { VITE_API_PROXY: `http://127.0.0.1:${api}` },
      line: (line) => {
        if (!line.includes('Local')) return
        writeFileSync(address, url + '/app\n')
        const what = live ? 'your live data' : onboarding ? 'an onboarding test' : 'a preview copy'
        console.log(`\nJob Applier on ${what}: ${url}/app\n`)
        if (!onboarding) return
        const notes = JSON.stringify(onboardingNotes(data, url + '/app'), null, 2)
        writeFileSync(onboardingFile, notes + '\n')
        console.log(notes + '\n')
      },
    })
    void vite.ended.then(() => stop(1, 'Stopped: the page server ended.'))
  }

  let busy = false
  const update = async () => {
    if (busy) return
    busy = true
    while (changed && !stopping) {
      changed = false
      await restart()
    }
    busy = false
  }
  let settled: ReturnType<typeof setTimeout> | undefined
  // Emails are built, and the database types made, only when Pikku generates.
  for (const [folder, generates] of [
    ['packages/functions/src', false],
    ['packages/emails/src', true],
    ['db', true],
  ] as const)
    watch(join(checkout, folder), { recursive: true }, (_event, file) => {
      if (!file || !written(file)) return
      if (generates) built = undefined
      changed = true
      clearTimeout(settled)
      // pikku-allow-timer: One save writes several files. Developer command, never deployed.
      settled = setTimeout(() => void update().catch((error: Error) => stop(1, error.message)), 200)
    })
  await update()
}

async function main() {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      data: { type: 'string' },
      from: { type: 'string' },
      fresh: { type: 'boolean', default: false },
      backup: { type: 'boolean', default: false },
      onboarding: { type: 'boolean', default: false },
      done: { type: 'boolean', default: false },
    },
  })
  const [mode, folder] = positionals
  if (values.onboarding || values.done) {
    if (mode !== 'copy' || !values.onboarding || values.data || values.from)
      throw new Error(
        'The onboarding test starts from an empty folder of its own, never from live or copied data. Use: bun run dev:copy --onboarding [--fresh | --done]',
      )
    if (!values.done) return serve(await onboardingSettings(values.fresh))
    const removed = await endOnboarding(onboardingFolder(resolve(checkout)))
    rmSync(onboardingFile, { force: true })
    return console.log(
      removed ? 'The onboarding test and its main thread are removed.' : 'Nothing to remove.',
    )
  }
  if (mode === 'prepare' && folder) return prepare(folder, values.backup)
  if (mode === 'live') return serve(liveSettings(values.data ?? installed))
  if (mode === 'copy') return serve(await copySettings(values.from, values.fresh))
  throw new Error(
    'Use: bun run dev:live [--data <folder>] or bun run dev:copy [--fresh] [--from <folder>] or bun run dev:copy --onboarding [--fresh | --done]',
  )
}
if (import.meta.main)
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error)
    process.exit(1)
  })
