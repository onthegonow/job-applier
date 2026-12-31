// The hot-reloading app on real data: `bun run dev:live` on the installed app's own data,
// `bun run dev:copy` on a private preview copy, and `bun run dev:copy --onboarding` on the empty
// folder of a new person. `bun run dev:deploy` moves a running dev:live to the newest main and
// loads the branch it is run from. See "Run locally" in the README.
//
// Vite serves the pages and reloads them itself. A saved backend file restarts the API server,
// after Pikku has generated again if the edit changed more than the inside of a function.
//
// `pikku dev` and `pikku watch` are not used for this. In this project their watchers and the
// emails build set each other off, so a pass never ends and a save is never applied. Pikku's
// in-process reload also keeps the old copy of an edited helper in the functions that import
// it, and cannot run in a preview copy, where starting a program is refused.
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import {
  cpSync,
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
import { channels } from './release/channel.js'

const checkout = fileURLToPath(new URL('..', import.meta.url))
const scratch = join(checkout, '.pikku-runtime')
const installed = join(homedir(), 'Library/Application Support/Job Applier/Data')
const migrations = join(checkout, 'db/sqlite')
const migrationFiles = () =>
  readdirSync(migrations)
    .filter((file) => /^[^.].*\.sql$/.test(file))
    .sort()
/** The exit code of `config.ts` when another server holds the data folder. */
const inUse = 75
/** The exit code of a live server that wants to be started again on newer code. */
const again = 76
/** `bun run dev` and the older tracker use these. */
const reserved = new Set([3000, 7104])

/** `CANDIDATE_PORT` in settings.rs. Job Applier RC looks for its live pages on the port after it. */
const candidatePort = 7304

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
    if (!backup || existsSync(file)) return file
    mkdirSync(join(data, 'backups'), { recursive: true })
    rmSync(file + '.part', { force: true })
    db.exec(`vacuum into '${(file + '.part').replaceAll("'", "''")}'`)
    renameSync(file + '.part', file)
    console.log('Safety copy: ' + file)
    return file
  }
  try {
    const day = 'dev-' + new Date().toLocaleDateString('sv')
    copy(day)
    const executor = new SqliteMigrationExecutor(db)
    await executor.ensureTrackingTable()
    const [next] = pendingMigrations(migrations, await executor.getApplied())
    // With none pending this only checks: live data must not run on code from before a migration.
    if (!next) return backup && (await migrate(executor, migrations))
    const before = `${day}-before-${basename(next, '.sql')}`
    // After a failed attempt the data may have changed since, so that copy is not enough.
    const retried = existsSync(join(data, 'backups', before + '.db'))
    const saved = copy(retried ? `${before}-${Date.now()}` : before)
    // Never `allowDestructive`: Pikku then refuses a migration that drops data.
    const said = (names: string[] = []) =>
      names.length && console.log('Migrations applied: ' + names.join(', '))
    const { applied } = await migrate(executor, migrations).catch((error: Error) => {
      said((error as Error & { applied?: string[] }).applied)
      const kept = backup ? ` The data from before it is in ${saved}` : ''
      throw new Error(`Migration failed: ${error.message.replace(/\s+/g, ' ')}${kept}`)
    })
    said(applied)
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
  // A preview server starts no browser itself. Its separate renderer prints the PDFs offline.
  env.JOB_APPLIER_RENDER_BUN = process.execPath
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
    // In a process of its own: removing it takes the folder's lock, which ends with the process.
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

/** What dev:deploy asks of the running dev:live, and what that answers. Both are in `scratch`. */
const deployFile = 'dev-deploy.json'
const answerFile = 'dev-deployed.json'
type Deploy = {
  id: string
  restarts: Restarts
  /** Pikku generates first: something other than functions changed. */
  generate: boolean
  /** Open pages load again once the new API answers. */
  reload: boolean
  /** Not asked for by a person, so it waits while a page has unsaved changes. */
  pull: boolean
  from: string
  to: string
  files: string[]
  /** Why the code went back to `from`. */
  failed?: string
}
/**
 * `applied`: the migrations that the data has. `moves`: this dev:live puts the new code in place
 * itself. An older one does not. `waits`: a page has unsaved changes, so nothing was done.
 */
type Answer = {
  id: string | null
  ok: boolean
  notes: string[]
  applied: string[]
  moves: true
  waits?: boolean
}

function readFile<T>(folder: string, name: string): T | undefined {
  try {
    return JSON.parse(readFileSync(join(folder, name), 'utf8')) as T
  } catch {
    return undefined
  }
}
/** Swapped into place, so the other command never reads half a file. */
function putFile(folder: string, name: string, value: Deploy | Answer) {
  writeFileSync(join(folder, name + '.part'), JSON.stringify(value))
  renameSync(join(folder, name + '.part'), join(folder, name))
}

/** `all` is the page server too, `api` only the API server, and `null` nothing. */
type Restarts = 'all' | 'api' | null

/** What a package.json says that no running program depends on. */
const asides = new Set(
  'name version private description license author repository homepage bugs keywords scripts'.split(
    ' ',
  ),
)
const installs = (json: string) => {
  try {
    const fields = Object.entries(JSON.parse(json) as object).filter(([name]) => !asides.has(name))
    return JSON.stringify(fields.sort(([a], [b]) => (a < b ? -1 : 1)))
  } catch {
    return json
  }
}

/**
 * What has to start again for these changed files. Vite reloads pages, styles, translations and
 * its own settings itself, so only other dependencies end it: it prepares those when it starts.
 * `versions` gives a file's text before and after.
 */
export function needsRestart(
  files: string[],
  versions: (file: string) => [string, string],
): Restarts {
  const packages = files.filter((file) => /(^|\/)package\.json$/.test(file))
  if (files.some((file) => /^(bun\.lock$|patches\/)/.test(file))) return 'all'
  for (const file of packages) {
    const [before, after] = versions(file)
    if (installs(before) !== installs(after)) return 'all'
  }
  const api =
    /^((packages\/(functions|emails)\/src|db|integrations|release)\/|pikku\.config\.json$)/
  if (files.some((file) => api.test(file) && written(file))) return 'api'
  // The API reads the app's version when it starts.
  const [before, after] = files.includes('package.json') ? versions('package.json') : ['', '']
  const version = (json: string) => /"version":\s*"[^"]*"/.exec(json)?.[0]
  return version(before) === version(after) ? null : 'api'
}

/**
 * Whether open pages have to load again, and not only take the changed modules: they keep answers
 * of the old functions, which new page code may not understand.
 */
export const reloadsPages = (files: string[]) =>
  files.some((file) => file.startsWith('packages/functions/src/') && written(file))

/** What must not reach the owner's data without a person: a line that says so, or null. */
export function waitsForPerson(files: string[], restarts: Restarts) {
  const migrations = files.filter((file) => /^db\/sqlite\/[^/]+\.sql$/.test(file))
  const what = [
    ...(migrations.length
      ? ['the migration ' + migrations.map((f) => basename(f)).join(', ')]
      : []),
    ...(restarts === 'all' ? ['new dependencies'] : []),
  ].join(' and ')
  return what
    ? `Not loaded by itself: main has ${what}. This and all that comes after it wait for: bun run dev:deploy`
    : null
}

/** Why a checkout must stay where it is, or null. */
export function blocked(state: { branch: string; changes: string; ahead: number }) {
  if (state.branch)
    return `it is on the branch ${state.branch}. Only a separate checkout without a branch is moved: git worktree add --detach <path> origin/main`
  if (state.changes) return 'it has local changes:\n' + state.changes
  if (state.ahead) return `it has ${state.ahead} commits that are not on main.`
  return null
}

function command(cwd: string, program: string, ...args: string[]) {
  const { status, stdout, stderr, error } = spawnSync(program, args, { cwd, encoding: 'utf8' })
  if (status !== 0)
    throw new Error(
      `Failed: ${basename(program)} ${args.join(' ')}\n${error?.message ?? stderr + stdout}`,
    )
  return stdout.trimEnd()
}

/** Puts the newer code in place, or all of the older code back if that fails. */
function move(
  target: string,
  { from, to, files, restarts }: Pick<Deploy, 'from' | 'to' | 'files' | 'restarts'>,
) {
  const place = (commit: string) => {
    command(target, 'git', 'checkout', '--quiet', '--detach', commit)
    if (restarts === 'all') command(target, process.execPath, 'install', '--frozen-lockfile')
    // Vite compiles them too, but a page must not ask for a new text before it is there.
    if (files.some((file) => /^apps\/app\/(messages|project\.inlang)\//.test(file)))
      command(join(target, 'apps/app'), process.execPath, 'run', 'i18n:compile')
  }
  try {
    place(to)
  } catch (error) {
    place(from)
    throw error
  }
}

/** A branch that is in the running dev:live and not on main yet. */
type Loaded = { branch: string; commit: string }

/** What `combine` wrote into its commit. No other commit has any. */
const loadedIn = (message: string): Loaded[] =>
  [...message.matchAll(/^Loaded: (\S+) ([0-9a-f]{40})$/gm)].map(([, branch, commit]) => ({
    branch: branch!,
    commit: commit!,
  }))

/** Both together without touching a file, or the files in which they conflict. */
function merged(cwd: string, a: string, b: string): { tree: string } | { conflicts: string[] } {
  const args = ['merge-tree', '--write-tree', '--name-only', '--no-messages', a, b]
  const { status, stdout, stderr } = spawnSync('git', args, { cwd, encoding: 'utf8' })
  const [tree, ...conflicts] = stdout.trim().split('\n')
  if (status === 0) return { tree: tree! }
  if (status === 1) return { conflicts }
  throw new Error(`Failed: git ${args.join(' ')}\n${stderr}`)
}

/**
 * What to do about a branch that was stacked on one that is on main now: it still has the older
 * copies of those commits, and git can join both copies without a conflict.
 */
function stacked(cwd: string, main: string, branches: Loaded[]) {
  return branches.flatMap(({ branch, commit }) => {
    // A minus is a commit that main has under another ID, a plus one that it does not have.
    const copies = command(cwd, 'git', 'cherry', main, commit).match(/^-/gm)?.length
    return copies
      ? [
          `${branch} still has older copies of ${copies} commits that are on main. Rebase it onto main and deploy it again.`,
        ]
      : []
  })
}

/** Whether main has everything in a commit, also after a rebase or a squash gave it another ID. */
function onMain(cwd: string, main: string, commit: string) {
  // Each commit that main does not have by its content starts with a plus.
  if (!/^\+/m.test(command(cwd, 'git', 'cherry', main, commit))) return true
  const both = merged(cwd, main, commit)
  return 'tree' in both && both.tree === command(cwd, 'git', 'rev-parse', main + '^{tree}')
}

/**
 * The commit that dev:live shows: main, and on top of it the branches that are not merged yet. The
 * commits that join them are only ever in that checkout. Which branches they are is in the message.
 */
export function combine(
  cwd: string,
  main: string,
  before: string,
  mine?: Loaded,
  unload: string[] = [],
) {
  const git = (...args: string[]) => command(cwd, 'git', ...args)
  const landed = ({ branch, commit }: Loaded) => {
    if (onMain(cwd, main, commit)) return true
    // It may have been rebased with other content since. Then the branch itself says so.
    const tip = git('for-each-ref', '--format=%(objectname)', `refs/heads/${branch}`)
    return !!tip && git('merge-base', main, tip) !== tip && onMain(cwd, main, tip)
  }
  const said = (commit: string) => git('log', '-1', '--format=%B', commit)
  const others = loadedIn(said(before)).filter(
    ({ branch }) => branch !== mine?.branch && !unload.includes(branch),
  )
  const all = mine ? [...others, mine] : others
  const gone = new Set(all.filter(landed))
  const branches = all.filter((one) => !gone.has(one))
  let to = main
  for (const [index, { branch, commit }] of branches.entries()) {
    const both = merged(cwd, to, commit)
    if ('conflicts' in both) {
      const other = branches
        .slice(0, index)
        .find((one) => 'conflicts' in merged(cwd, one.commit, commit))
      const what = 'conflicts' in merged(cwd, main, commit) || !other ? 'main' : other.branch
      throw new Error(
        [
          `Not deployed: ${branch} conflicts with ${what} in ${both.conflicts.join(', ')}. The app stays as it is. Rebase one of them and deploy it again, or take out each one that is in the way with --unload <branch>.`,
          ...stacked(cwd, main, branches),
        ].join('\n'),
      )
    }
    const lines = branches.slice(0, index + 1).map((one) => `Loaded: ${one.branch} ${one.commit}`)
    const message = `Only for dev:live: branches that are not on main yet\n\nMain: ${main}\n${lines.join('\n')}`
    const by = ['-c', 'user.name=dev:deploy', '-c', 'user.email=dev-deploy@localhost']
    to = git(...by, 'commit-tree', both.tree, '-p', to, '-p', commit, '-m', message)
  }
  // The message names all that went in.
  if (branches.length && said(to) === said(before)) to = before
  return { to, branches: branches.map(({ branch }) => branch), landed: [...gone] }
}

/**
 * TypeScript's codes for syntax (1000 to 1999), for a name declared twice, and for a name, file or
 * export that is not there. Bun runs the second of two functions with one name and says nothing.
 */
const breaks = /^(1\d{3}|2300|2304|2305|2306|2307|2323|2393|2451|2459|2460|2528|2552|2614|2724)$/
/** Made by Pikku and the pages' build, which the check does not run. It has some of the code that runs now. */
const generated = /@project\/emails|#pikku|#job-db|@sdk\/api|\.pikku\/|\.gen\b|paraglide/

/** The mistakes that stop this code or hide a part of it. Other type errors are left to `verify`. */
export async function brokenCode(folder: string, projects: string[]) {
  const tsc = join(checkout, 'node_modules/.bin/tsc')
  const outputs = projects.map(async (project) => {
    const args = [tsc, '--noEmit', '--pretty', 'false', '-p', project]
    const child = spawn(process.execPath, args, { cwd: folder, stdio: ['ignore', 'pipe', 'pipe'] })
    let said = ''
    for (const stream of [child.stdout, child.stderr]) stream.on('data', (text) => (said += text))
    const code = await new Promise((done, failed) =>
      child.once('error', failed).once('close', done),
    )
    // Without a single error in a file, the check itself went wrong.
    if (code && !/\(\d+,\d+\): error TS/.test(said))
      throw new Error('The code check failed: ' + said)
    return said
  })
  const found = (await Promise.all(outputs))
    .join('\n')
    .matchAll(/^(.+\(\d+),\d+\): error TS(\d+): (.*)$/gm)
  const lines = [...found]
    .filter(([line, , code]) => breaks.test(code!) && !generated.test(line))
    .map(([, at, , reason]) => `${at!.replace(/^(\.\.\/)+/, '').replace('(', ':')}: ${reason}`)
  return [...new Set(lines)]
}

/** Refuses a commit whose code is broken, before the running app moves to it. */
async function checkCode(target: string, to: string, main: string) {
  const folder = join(target, '.pikku-runtime/deploy/check')
  if (existsSync(join(folder, '.git')))
    command(folder, 'git', 'checkout', '--quiet', '--force', '--detach', to)
  else {
    command(target, 'git', 'worktree', 'prune')
    command(target, 'git', 'worktree', 'add', '--quiet', '--force', '--detach', folder, to)
  }
  const needs = command(folder, 'git', 'ls-files', '-s', '*package.json', 'bun.lock', 'patches')
  const stamp = join(folder, 'node_modules/.checked')
  const wanted = createHash('sha256').update(needs).digest('hex')
  if (!existsSync(stamp) || readFileSync(stamp, 'utf8') !== wanted) {
    command(folder, process.execPath, 'install', '--frozen-lockfile', '--ignore-scripts')
    writeFileSync(stamp, wanted)
  }
  for (const made of ['.pikku', 'packages/functions/.pikku', 'packages/functions/src/scaffold'])
    if (existsSync(join(target, made)))
      cpSync(join(target, made), join(folder, made), { recursive: true })
  const broken = await brokenCode(folder, ['.', 'apps/app'])
  if (!broken.length) return
  const more = broken.length > 10 ? [`and ${broken.length - 10} more`] : []
  throw new Error(
    [
      'Not deployed: the combined code is broken. The app stays as it is.',
      ...[...broken.slice(0, 10), ...more].map((line) => '  ' + line),
      ...stacked(target, main, loadedIn(command(target, 'git', 'log', '-1', '--format=%B', to))),
    ].join('\n'),
  )
}

/** Asks the running dev:live to use the code that is there, and waits until it has. */
const ask = (there: string, request: Deploy) =>
  new Promise<Answer>((done, failed) => {
    const watcher = watch(there, () => {
      const found = readFile<Answer>(there, answerFile)
      if (found?.id !== request.id) return
      watcher.close()
      done(found)
    })
    AbortSignal.timeout(300_000).addEventListener('abort', () =>
      failed(new Error('dev:live did not answer within 5 minutes. Look at its output.')),
    )
    putFile(there, deployFile, request)
  })

/** The migrations that the data has and this code does not. The code must not start on that data. */
const missing = (target: string, commit: string, applied: string[]) => {
  const files = command(target, 'git', 'ls-tree', '--name-only', commit, 'db/sqlite/').split('\n')
  return applied.filter((file) => !files.includes('db/sqlite/' + file))
}
const tooOld = (files: string[]) =>
  `The new code stays, because the older code cannot run on the data any more: ${files.join(', ')} is applied. Fix the new code and deploy again.`

async function askApi(there: string, what: string): Promise<unknown> {
  const page = new URL(readFileSync(join(there, 'dev-live.url'), 'utf8').trim())
  const response = await fetch(new URL('/api/editor/' + what, page), {
    method: 'POST',
    headers: { origin: page.origin, 'content-type': 'application/json' },
    body: '{}',
    signal: AbortSignal.timeout(10_000),
  })
  if (!response.ok) throw new Error(`The API answered ${response.status}.`)
  return response.json()
}
/** The updater's own hold: no new step starts, and it says how many still run. */
const holdWork = (there: string, what: 'prepare' | 'finish') =>
  askApi(there, 'updates/' + what) as Promise<{ held?: boolean; working?: number }>

/**
 * Whether nothing runs, and nothing new starts. It gives up soon: the next pull asks again. An API
 * that never answers is down, and then the new commit may be what repairs it.
 */
async function quiet(there: string) {
  let down = true
  for (let look = 0; look < 10; look++) {
    const answer = await holdWork(there, 'prepare').catch(() => undefined)
    if (answer?.held && !answer.working) return true
    if (answer) down = false
    // pikku-allow-timer: Developer command, never deployed.
    await new Promise((done) => setTimeout(done, 2000))
  }
  return down
}
/** How a pull ends when nothing is wrong and the same commit has to be tried again. */
const later = 75

async function deploy(
  target: string,
  { unload = [], pull }: { unload?: string[]; pull?: boolean },
) {
  if (!existsSync(join(target, '.git'))) throw new Error('No checkout at ' + target)
  const git = (...args: string[]) => command(target, 'git', ...args)
  const there = join(target, '.pikku-runtime')
  mkdirSync(join(there, 'deploy'), { recursive: true })
  // One at a time: each builds on what the last one loaded.
  const until = Date.now() + 300_000
  while (!(await free(join(there, 'deploy')))) {
    if (Date.now() > until) throw new Error('Not deployed: another deploy is still under way.')
    // pikku-allow-timer: Developer command, never deployed.
    await new Promise((done) => setTimeout(done, 500))
  }

  // From the worktree of a branch, that branch is loaded.
  let mine: Loaded | undefined
  const here = (...args: string[]) => command(checkout, 'git', ...args)
  const branch = resolve(checkout) === resolve(target) ? '' : here('branch', '--show-current')
  if (branch && branch !== 'main' && !unload.length) {
    if (here('status', '--porcelain'))
      throw new Error(`Not deployed: ${branch} has changes that are not committed.`)
    mine = { branch, commit: here('rev-parse', 'HEAD') }
    git('fetch', '--quiet', resolve(checkout), mine.commit)
  }
  git('fetch', '--quiet', 'origin', '+refs/heads/main:refs/remotes/origin/main')
  // Another worktree can fetch at any moment, so the name is read once.
  const main = git('rev-parse', 'origin/main')
  const from = git('rev-parse', 'HEAD')
  const reason = blocked({
    branch: git('branch', '--show-current'),
    changes: git('status', '--porcelain'),
    ahead: loadedIn(git('log', '-1', '--format=%B')).length
      ? 0
      : Number(git('rev-list', '--count', `${main}..HEAD`)),
  })
  if (reason) throw new Error(`Not deployed. ${target} was left alone: ${reason}`)

  const { to, branches, landed } = combine(target, main, from, mine, unload)
  const shows = `main ${main.slice(0, 7)}${branches.map((name) => ` + ${name}`).join('')}`
  if (from === to) return pull || console.log(`Already at ${shows}. Nothing to deploy.`)
  for (const one of landed) console.log(`${one.branch} is on main.`)
  const files = git('diff', '--name-only', '--no-renames', from, to).split('\n').filter(Boolean)
  const at = (commit: string, file: string) =>
    git('ls-tree', commit, '--', file) ? git('show', `${commit}:${file}`) : ''
  const last = readFile<Answer>(there, answerFile)
  const frozen = (last?.applied ?? []).filter((file) => files.includes('db/sqlite/' + file))
  if (frozen.length)
    throw new Error(
      `Not deployed: ${frozen.join(', ')} is applied to the data already, and this changes or removes it. Keep the file as it was loaded, and put any correction in a new migration.`,
    )
  await checkCode(target, to, main)
  const request: Deploy = {
    id: randomBytes(8).toString('hex'),
    restarts: needsRestart(files, (file) => [at(from, file), at(to, file)]),
    generate: files.some((file) => /^(db|packages\/emails)\/|^pikku\.config\.json$/.test(file)),
    reload: reloadsPages(files),
    pull: !!pull,
    from,
    to,
    files,
  }

  // Taking the lock says that no dev server runs there, and keeps one from starting meanwhile.
  const running = !(await free(there))
  if (running && !last?.moves)
    throw new Error(
      last
        ? 'Not deployed: the running dev:live is older than this command. The main thread has to stop it, move its checkout to the newest main and start it again, once.'
        : 'Not deployed: the dev server that runs there does not listen for deploys. It is dev:copy, or still starting.',
    )
  if (!running) {
    move(target, request)
    return console.log(`${shows}\ndev:live is not running there. It uses this when you start it.`)
  }
  const waits = pull ? waitsForPerson(files, request.restarts) : null
  if (waits) return console.log(waits)
  const holds = pull && request.restarts === 'api'
  try {
    if (holds && !(await quiet(there))) {
      console.log('The new main waits until the steps that run now are done.')
      return process.exit(await letGo(there, later))
    }
    await load(target, there, request, shows)
  } finally {
    if (holds) await letGo(there)
  }
}

/** Lifts the hold. If the API does not answer, the hold ends by itself after five minutes. */
const letGo = (there: string, code = 0) =>
  holdWork(there, 'finish').then(
    () => code,
    () => code,
  )

/** Asks the API itself which commit it started on, and throws unless that is the code of `to`. */
export async function answering(target: string, there: string, to: string) {
  const { commit } = (await askApi(there, 'preview')) as { commit?: string }
  if (!commit)
    return 'Not proven: this dev:live is older than the check that asks the API for its commit. It works from the next start of dev:live.'
  const git = (...args: string[]) => command(target, 'git', ...args)
  const files = git('diff', '--name-only', '--no-renames', commit, to).split('\n').filter(Boolean)
  const at = (from: string, file: string) =>
    git('ls-tree', from, '--', file) ? git('show', `${from}:${file}`) : ''
  // Pages alone do not restart the API, so it may have started on an older commit.
  if (needsRestart(files, (file) => [at(commit, file), at(to, file)]))
    throw new Error(
      `The new code is in place, but the API that answers started on ${commit.slice(0, 7)} and not on ${to.slice(0, 7)}. Look at the output of dev:live.`,
    )
  return `The API answers with the code of ${to.slice(0, 7)}.`
}

/** Has the running dev:live use a commit, and brings the older one back if that fails. */
async function load(target: string, there: string, request: Deploy, shows: string) {
  const { from, to, files } = request
  const answer = await ask(there, request)
  if (answer.waits) {
    console.log('The new main waits until the changes in the open page are saved.')
    process.exitCode = later
    return
  }
  for (const note of answer.notes) console.log(note)
  if (!answer.ok) {
    if (command(target, 'git', 'rev-parse', 'HEAD') === from)
      throw new Error('Not deployed: the new code did not start. The older code runs again.')
    const without = missing(target, from, answer.applied)
    if (without.length) throw new Error(`The new code did not start. ${tooOld(without)}`)
    const id = request.id + '-back'
    const back = { ...request, id, pull: false, generate: true, from: to, to: from }
    const { ok } = await ask(there, back)
    throw new Error(
      `Not deployed: the new code did not start, and the output of dev:live says why. The older code is back${ok ? ' and runs' : ', but does not start either'}.`,
    )
  }
  const proof = await answering(target, there, to)
  console.log('Loaded: ' + shows)
  console.log(proof)
  if (files.includes('scripts/dev-data.ts'))
    console.log('dev:live itself changed. It uses its new code from its next start.')
  console.log(
    {
      all: 'dev:live restarted, because dependencies changed.',
      api: request.reload
        ? 'The API server restarted, and open pages load again. One with unsaved changes waits until they are saved.'
        : 'The API server restarted. The pages stayed up.',
      none: 'Nothing had to restart.',
    }[request.restarts ?? 'none'],
  )
}

/** Runs the live server, and runs it again on its newest code when a deploy asks for that. */
async function keepLive(args: string[]) {
  let child: ChildProcess | undefined
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const)
    process.on(signal, () => child?.kill(signal))
  let code: number | null = again
  // New dependencies that are in place, until the server has started on them.
  let moved: Deploy | undefined
  while (code === again) {
    child = spawn(
      process.execPath,
      ['--no-env-file', fileURLToPath(import.meta.url), 'serve-live', ...args],
      { stdio: 'inherit' },
    )
    code = await new Promise((done) => child!.once('close', done))
    const last = readFile<Answer>(scratch, answerFile)
    if (code && code !== again && moved && last?.id === null) {
      const without = missing(checkout, moved.from, last.applied)
      if (without.length || moved.failed) {
        console.error(without.length ? tooOld(without) : 'The older code does not start either.')
        putFile(scratch, answerFile, { ...last, id: moved.id, ok: false })
        break
      }
      const failed = 'The new code did not start.'
      moved = { ...moved, failed }
      move(checkout, { ...moved, from: moved.to, to: moved.from })
      putFile(scratch, deployFile, moved)
      code = again
      continue
    }
    const request = code === again ? readFile<Deploy>(scratch, deployFile) : undefined
    if (!request) continue
    // Nothing of the old server runs any more.
    try {
      move(checkout, request)
      moved = request
    } catch (error) {
      const failed = `The older code is back. ${error instanceof Error ? error.message : error}`
      console.error(failed)
      moved = { ...request, failed }
      putFile(scratch, deployFile, moved)
    }
  }
  process.exit(code ?? 1)
}

/** Takes a folder's lock. False when another process has it. */
const free = (folder: string) =>
  lockDataFolder(folder).then(
    () => true,
    () => false,
  )

/** Before anything is read or copied: one dev server for each checkout. */
async function claimCheckout() {
  mkdirSync(scratch, { recursive: true })
  await lockDataFolder(scratch).catch(() => {
    throw new Error(
      'Not started: this checkout already runs a dev server. Use one worktree for each.',
    )
  })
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
  const running = new Set<{ child: ChildProcess; ended: Promise<number | null> }>()
  const address = join(scratch, live ? 'dev-live.url' : 'dev-copy.url')
  let stopping = false
  // A deploy that this start or this reload has still to answer.
  let deployed: string | null = null
  let notes: string[] = []
  let failed = false
  let started = false
  let applied = (live && readFile<Answer>(scratch, answerFile)?.applied) || []
  const answer = (ok: boolean, waits?: boolean) => {
    if (live) putFile(scratch, answerFile, { id: deployed, ok, notes, applied, moves: true, waits })
    deployed = null
    notes = []
  }

  const run = (
    name: string,
    command: string[],
    more: {
      env?: object
      cwd?: string
      line?: (line: string) => void
      quiet?: boolean
      ipc?: boolean
    } = {},
  ) => {
    const child = spawn(command[0]!, command.slice(1), {
      cwd: more.cwd ?? checkout,
      env: { ...clean, ...more.env },
      stdio: ['ignore', 'pipe', 'pipe', ...(more.ipc ? (['ipc'] as const) : [])],
    })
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
        running.delete(it)
        done(null)
      })
      child.once('close', (code) => {
        running.delete(it)
        // A step that went well has nothing to say.
        if (code && !stopping && !more.line)
          for (const line of held) console.error(`[${name}] ${line}`)
        done(code)
      })
    })
    const it = { child, ended }
    running.add(it)
    return it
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
    // Before the first start, `keepLive` decides what happens and answers the deploy.
    if (!started) deployed = null
    if ((deployed || !started) && code !== again) answer(false)
    await Promise.all([...running].map(end))
    process.exit(code)
  }
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const)
    process.on(signal, () => void stop(0))

  const ready = async () => {
    const args = ['prepare', data, ...(live ? ['--backup'] : [])]
    const command = [process.execPath, fileURLToPath(import.meta.url), ...args]
    const line = (text: string) => {
      if (/^(Safety copy|Migrations applied|Migration failed): /.test(text)) notes.push(text)
      const [, names] = /^Migrations applied: (.*)/.exec(text) ?? []
      if (names) applied = [...new Set([...applied, ...names.split(', ')])]
    }
    const code = await run('data', command, { line }).ended
    if (code === inUse)
      await stop(
        inUse,
        'Not started: another Job Applier is using this data. Quit the Job Applier app, or the other dev server, then run this again.',
      )
    if (code === 0) applied = migrationFiles()
    return code === 0
  }
  if (live) {
    const request = readFile<Deploy>(scratch, deployFile)
    deployed = request?.id ?? null
    if (request?.failed) notes.push(request.failed)
    failed = !!request?.failed
    rmSync(join(scratch, deployFile), { force: true })
  }
  // First of all, so a refusal is immediate and nothing is generated for it.
  if (!(await ready())) return stop(1, 'Not started: the data could not be prepared.')

  let app = 0
  let api = 0
  let url = ''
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
  // The page server says whether an open page has unsaved changes, and is told when pages must
  // wait for the API. See `followDeploys` in apps/app/vite.config.ts.
  let unsaved = false
  const pages = (tell: 'hold' | 'done') =>
    new Promise<void>((done) => {
      if (!vite?.child.connected) return done()
      vite.child.send({ pages: tell }, () => done())
    })
  let built: string | undefined
  let changed = true
  const finish = (...args: string[]) => run('pikku', pikku(...args), { quiet: true }).ended

  // The migrations that may reach live data: those of the start, and of each deploy.
  let allowed = migrationFiles().join()
  // Whether the running server has the newest code.
  let current = false
  const restart = async () => {
    current = false
    // A migration still being written must not reach live data because a file was saved.
    if (live && migrationFiles().join() !== allowed)
      return console.log(
        'Not restarted: db/sqlite has changed. A deploy, or a new start of dev:live, applies it to your live data.',
      )
    // Read before the running server stops, and handed to the new one: a server in a preview
    // cannot start the program that reads the code.
    const read = async () => {
      const code = await finish('meta', 'functions', 'list', `--state-output=${state}`)
      return code === 0 ? contract(state) : undefined
    }
    let shape = built === undefined ? undefined : await read()
    if (stopping || changed) return
    if (shape === undefined || shape !== built) {
      console.log('Generating…')
      built = undefined
      // The types of the tables come first: `pikku all` refuses code that names a new one without them.
      const exit = (await finish('db', 'codegen')) || (await finish('all'))
      shape = exit === 0 ? await read() : undefined
      if (stopping || changed) return
      if (!shape) return console.error('Not restarted. Fix the error above and save again.')
      built = shape
    }

    const old = server
    server = undefined
    if (old) await end(old)
    if (stopping || !(await ready())) return
    if (!vite) {
      // Only now: generating takes long enough for another program to take a port.
      app = await freePort(live ? 7204 : 0)
      api = await freePort(live ? 7205 : 0, [app])
      url = `http://127.0.0.1:${app}`
    }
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
        env: {
          ...env,
          FRONTEND_URL: url,
          PIKKU_RUNTIME_DIR: runtime,
          // Read now, because this is the code that the new process loads.
          JOB_APPLIER_DEV_COMMIT: command(checkout, 'git', 'rev-parse', 'HEAD'),
        },
        line: (line) => line.includes('pikku: ready on http://') && listening(),
      },
    )
    server = next
    void next.ended.then((code) => {
      if (server !== next || stopping) return
      server = undefined
      current = false
      if (code === inUse) return stop(inUse, 'Stopped: another Job Applier took this data.')
      console.error('The API server stopped. Fix the error above and save again.')
    })
    if ((await Promise.race([up, next.ended])) !== 'up' || stopping) return
    if (vite) {
      current = true
      return console.log('The API server restarted with your change.')
    }
    let shown = () => {}
    const serving = new Promise<void>((done) => (shown = done))
    vite = run('app', [join(checkout, 'node_modules/.bin/vite'), 'dev', '--port', String(app)], {
      cwd: join(checkout, 'apps/app'),
      env: { VITE_API_PROXY: `http://127.0.0.1:${api}` },
      ipc: live,
      line: (line) => {
        if (!line.includes('Local')) return
        writeFileSync(address, url + '/app\n')
        const what = live ? 'your live data' : onboarding ? 'an onboarding test' : 'a preview copy'
        console.log(`\nJob Applier on ${what}: ${url}/app\n`)
        shown()
        if (!onboarding) return
        const notes = JSON.stringify(onboardingNotes(data, url + '/app'), null, 2)
        writeFileSync(onboardingFile, notes + '\n')
        console.log(notes + '\n')
      },
    })
    vite.child.on('message', (said: { unsaved?: boolean }) => (unsaved = !!said.unsaved))
    const closed = vite.ended.then(() => stop(1, 'Stopped: the page server ended.'))
    await Promise.race([serving, closed])
    // The same pages for Job Applier RC, on its own server and data. If this ends, nothing else does.
    if (live && !stopping && existsSync(`/Applications/${channels.rc.name}.app`)) {
      const port = String(candidatePort + 1)
      run(
        'rc pages',
        [join(checkout, 'node_modules/.bin/vite'), 'dev', '--port', port, '--logLevel', 'warn'],
        {
          cwd: join(checkout, 'apps/app'),
          env: {
            VITE_API_PROXY: `http://127.0.0.1:${candidatePort}`,
            VITE_SECOND_SERVER: '1',
          },
        },
      )
    }
    current = !stopping && server === next
  }

  let pass: Promise<void> | undefined
  /** Restarts until nothing is newer. A second call waits for the same work. */
  const update = () => {
    const work = async () => {
      while (changed && !stopping) {
        changed = false
        await restart()
      }
    }
    pass ??= work().finally(() => (pass = undefined))
    return pass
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
  if (!live || stopping) return
  // The server is up, or its output says what to fix. From here a deploy can be asked for.
  const take = async () => {
    const request = readFile<Deploy>(scratch, deployFile)
    if (!request || stopping) return
    if (request.restarts === 'all')
      return void stop(again, 'Restarting for a deploy with new dependencies.')
    rmSync(join(scratch, deployFile), { force: true })
    if (request.pull && unsaved) {
      deployed = request.id
      return answer(false, true)
    }
    if (request.reload) await pages('hold')
    let there = true
    try {
      move(checkout, request)
    } catch (error) {
      there = false
      notes.push(error instanceof Error ? error.message : String(error))
    }
    allowed = migrationFiles().join()
    if (request.restarts) changed = true
    if (request.generate) built = undefined
    await update()
    if (current) await pages('done')
    deployed = request.id
    answer(there && current)
  }
  const taken = () => void take().catch((error: Error) => stop(1, error.message))
  watch(scratch, (_event, file) => {
    if (file === deployFile) taken()
  })
  started = true
  answer(current && !failed)
  // One that was asked for during the start.
  taken()

  // What is merged comes in by itself, through the same command as a person's deploy.
  let seen: string | undefined
  let told = ''
  const pull = async () => {
    let main = ''
    const remote = ['git', 'ls-remote', 'origin', 'refs/heads/main']
    const asked = run('main', remote, {
      quiet: true,
      env: { GIT_TERMINAL_PROMPT: '0' },
      line: (l) => (main ||= l),
    })
    // pikku-allow-timer: Bound this owned child process. Its end clears the deadline.
    const late = setTimeout(() => asked.child.kill('SIGKILL'), 20_000)
    const code = await asked.ended
    clearTimeout(late)
    main = /^[0-9a-f]{40}(?=\s)/.exec(main)?.[0] ?? ''
    // Without a network there is nothing to say. An unsaved page would only be asked again.
    if (code !== 0 || !main || main === seen || unsaved || stopping) return
    const lines: string[] = []
    const args = ['deploy', '--checkout', checkout, '--pull']
    const command = [process.execPath, '--no-env-file', fileURLToPath(import.meta.url), ...args]
    const ended = await run('main', command, { quiet: true, line: (l) => lines.push(l) }).ended
    // A commit that fails or waits for a person is not tried again. The next one is.
    if (ended !== later) seen = main
    const text = lines.map((line) => `[main] ${line}`).join('\n')
    if (text && text !== told && !stopping) console.log(text)
    told = text
  }
  const next = () =>
    // pikku-allow-timer: Developer command, never deployed. One look ends before the next.
    setTimeout(() => void pull().catch(console.error).finally(next), 30_000)
  next()
}

async function main() {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      unload: { type: 'string', multiple: true },
      pull: { type: 'boolean', default: false },
      data: { type: 'string' },
      from: { type: 'string' },
      fresh: { type: 'boolean', default: false },
      backup: { type: 'boolean', default: false },
      onboarding: { type: 'boolean', default: false },
      done: { type: 'boolean', default: false },
      checkout: { type: 'string', default: join(checkout, '../ja-live') },
    },
  })
  const [mode, folder] = positionals
  if (values.onboarding || values.done) {
    if (mode !== 'copy' || !values.onboarding || values.data || values.from)
      throw new Error(
        'The onboarding test starts from an empty folder of its own, never from live or copied data. Use: bun run dev:copy --onboarding [--fresh | --done]',
      )
    if (!values.done) {
      await claimCheckout()
      return serve(await onboardingSettings(values.fresh))
    }
    const removed = await endOnboarding(onboardingFolder(resolve(checkout)))
    rmSync(onboardingFile, { force: true })
    return console.log(
      removed ? 'The onboarding test and its main thread are removed.' : 'Nothing to remove.',
    )
  }
  if (mode === 'prepare' && folder) return prepare(folder, values.backup)
  if (mode === 'deploy') {
    await deploy(resolve(values.checkout), values)
    return
  }
  if (mode === 'live') return keepLive(values.data ? ['--data', values.data] : [])
  if (mode === 'serve-live') {
    const settings = liveSettings(values.data ?? installed)
    await claimCheckout()
    return serve(settings)
  }
  if (mode === 'copy') {
    await claimCheckout()
    return serve(await copySettings(values.from, values.fresh))
  }
  throw new Error(
    'Use: bun run dev:live [--data <folder>] or bun run dev:copy [--fresh] [--from <folder>] or bun run dev:copy --onboarding [--fresh | --done] or bun run dev:deploy [--checkout <path>] [--unload <branch>]…',
  )
}
if (import.meta.main)
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error)
    process.exit(1)
  })
