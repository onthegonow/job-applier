// Makes a private copy of the app's data for preview mode. The source is only read.
import { Database, constants } from 'bun:sqlite'
import { randomBytes, randomUUID } from 'node:crypto'
import {
  constants as files,
  chmodSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  closeSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { basename, dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { migrate } from '@pikku/migrator-sql'
import { SqliteMigrationExecutor, loadSqliteRuntime } from '@pikku/migrator-sql/sqlite'
import { jobApplierPaths, within } from '../packages/functions/src/job-applier/storage.js'
import { previewMarker } from '../packages/functions/src/lib/preview.js'

const migrations = fileURLToPath(new URL('../db/sqlite', import.meta.url))

// Every path the app reads below JOB_APPLIER_ROOT. Anything else stays behind, including
// local/sheet.json, which only names the live Google Sheet.
const readByApp = [
  'local/profile.json',
  'local/company-sites.json',
  'local/inbox-settings.json',
  'local/letter-profile.json',
  'local/letter-voice.json',
  'local/letter-outline.json',
  'local/applications',
  'local/resumes',
  'local/cv-editor',
  'local/submission-forms',
  'local/document-reviews',
  'local/ranking',
  'local/inbox',
  'local/outreach/queue.json',
  'outputs/opportunity-scout/jobs.json',
  'outputs/opportunity-scout/archive',
  'outputs/job-applier',
]
const never = new Set([
  'private-backups',
  'signing',
  'toolchain',
  'release',
  'application-writes',
  'sheet-writes',
  'intakes',
  'node_modules',
])
// Dotfiles cover .env files, lock folders and half-written files.
const excluded = (name: string) =>
  name.startsWith('.') ||
  never.has(name) ||
  /\.(?:lock|lease|tmp|pem|key|p12|pfx|cer|crt|mobileprovision|keychain(?:-db)?|env)$/i.test(name)

function fail(message: string): never {
  throw new Error(message)
}

function realIfPresent(path: string): string {
  if (existsSync(path)) return realpathSync(path)
  const parent = dirname(path)
  return parent === path ? path : join(realIfPresent(parent), basename(path))
}

function insideCheckout(path: string): boolean {
  for (let at = path; ; at = dirname(at)) {
    if (existsSync(join(at, '.git'))) return true
    if (dirname(at) === at) return false
  }
}

function checkFolders(fromArg: string, toArg: string) {
  if (!existsSync(fromArg) || !statSync(fromArg).isDirectory())
    fail('The source folder does not exist.')
  const from = realpathSync(fromArg)
  const requested = resolve(toArg)
  const to = realIfPresent(requested)
  if (from === to) fail('The source and the copy are the same folder.')
  if (lstatSync(requested, { throwIfNoEntry: false })?.isSymbolicLink())
    fail('The destination is a link. Choose a real folder.')
  if (within(to, from) || insideCheckout(to)) fail('The destination is inside a source checkout.')
  if (within(from, to)) fail('The destination contains the source.')
  if (existsSync(to)) {
    if (!statSync(to).isDirectory()) fail('The destination is not a folder.')
    if (readdirSync(to).length && !existsSync(join(to, previewMarker)))
      fail('The destination is not empty and was not made by this command.')
  }
  return { from, to }
}

function readHeader(file: string) {
  const header = Buffer.alloc(28)
  const handle = openSync(file, 'r')
  readSync(handle, header, 0, 28, 0)
  closeSync(handle)
  if (header.subarray(0, 15).toString() !== 'SQLite format 3')
    fail('The source database is not a SQLite file.')
  return { wal: header[18] === 2, changes: header.readUInt32BE(24) }
}

/** What changes with every write, or nothing while a write is under way. */
function restingState(file: string): string | undefined {
  if (existsSync(file + '-journal')) return
  const { ino, size, mtimeNs } = statSync(file, { bigint: true })
  return [ino, size, mtimeNs, readHeader(file).changes].join(':')
}

/**
 * Outside WAL mode a reader's lock makes a live write fail. SQLite therefore never opens
 * the live file: its bytes are cloned between two writes, and only the clone is read.
 */
async function cloneBetweenWrites(source: string, clone: string) {
  const until = Date.now() + 30_000
  do {
    const before = restingState(source)
    if (before) {
      copyFileSync(source, clone, files.COPYFILE_FICLONE)
      if (restingState(source) === before) return
      rmSync(clone, { force: true })
    }
    // pikku-allow-timer: Wait for a gap between two writes of the live app. The loop has a deadline.
    await new Promise((resolve) => setTimeout(resolve, 5 + Math.random() * 20))
  } while (Date.now() < until)
  fail(
    'The live database kept changing or has an unfinished journal. Nothing was copied. Try again when the app is idle.',
  )
}

/**
 * Open a WAL source without creating, changing or recovering any file beside it.
 * A plain read-only connection still writes read marks into the -shm file, so a
 * database in use is opened with that file read-only too.
 */
function openSource(file: string): Database {
  const wal = existsSync(file + '-wal')
  const shm = existsSync(file + '-shm')
  if (existsSync(file + '-journal'))
    fail('The source database has an unfinished journal. Try again when the app is idle.')
  let options = 'mode=ro'
  if (wal && shm) options += '&readonly_shm=1'
  // Closed cleanly: no process has it open, and SQLite would otherwise create both files.
  else if (!wal && !shm) options += '&immutable=1'
  else fail('The source database is only partly open. Start the live app, then try again.')
  const flags = constants.SQLITE_OPEN_READONLY | constants.SQLITE_OPEN_URI
  // bun:sqlite accepts raw SQLite flags, which its types leave out.
  return new Database(
    pathToFileURL(file).href + '?' + options,
    flags as unknown as { readonly: true },
  )
}

async function copyDatabase(source: string, target: string) {
  if (!readHeader(source).wal) {
    const clone = target + '.clone'
    await cloneBetweenWrites(source, clone)
    const db = new Database(clone)
    try {
      const check = db.query<{ integrity_check: string }, []>('pragma integrity_check').get()
      if (check?.integrity_check !== 'ok') fail('The cloned database failed its integrity check.')
      db.query('vacuum into ?').run(target)
    } finally {
      db.close()
      for (const end of ['', '-journal', '-wal', '-shm']) rmSync(clone + end, { force: true })
    }
    return
  }
  const idle = !existsSync(source + '-wal')
  const db = openSource(source)
  try {
    db.exec('pragma busy_timeout=10000')
    db.query('vacuum into ?').run(target)
  } finally {
    db.close()
  }
  if (idle && existsSync(source + '-wal'))
    fail('The live app opened its database during the copy. Run the command again.')
}

/** The same folder as it can appear in plain text, inside JSON and in a file URL. */
function rewrites(folders: (readonly [string, string])[]) {
  const forms = (path: string) => [
    path,
    JSON.stringify(path).slice(1, -1),
    pathToFileURL(path).pathname,
  ]
  const pairs = folders.flatMap(([old, next]) => {
    const target = forms(next)
    return forms(old).map((form, i) => [form, target[i]!] as const)
  })
  return [...new Map(pairs)].toSorted(([a], [b]) => b.length - a.length)
}
type Rewrites = ReturnType<typeof rewrites>

const ends = ['/', '"', '\\', "'", '?', '#', '<', '&', ')']
function rewriteText(text: string, paths: Rewrites) {
  for (const [old, next] of paths) {
    for (const end of ends) text = text.replaceAll(old + end, () => next + end)
    if (text.endsWith(old)) text = text.slice(0, -old.length) + next
  }
  return text
}
const mentions = (data: Buffer, paths: Rewrites) => paths.some(([old]) => data.includes(old + '/'))

function copyFiles(from: string, to: string, paths: Rewrites) {
  const { local, opportunities, applier } = jobApplierPaths(from)
  // The private folders may themselves be links, for example in a second worktree.
  const allowed = [from, local, opportunities, applier].filter(existsSync).map(realpathSync)
  const totals = { files: 0, skippedLinks: 0, vanished: 0, unchangedMentions: 0 }
  const visit = (source: string, target: string, parents: string[]) => {
    const link = lstatSync(source, { throwIfNoEntry: false })
    if (!link) return
    let real: string
    try {
      real = realpathSync(source)
    } catch {
      totals.skippedLinks++
      return
    }
    if (
      link.isSymbolicLink() &&
      (parents.includes(real) ||
        !allowed.some((root) => within(real, root)) ||
        relative(from, real).split('/').some(excluded))
    ) {
      totals.skippedLinks++
      return
    }
    const info = statSync(real)
    if (info.isDirectory()) {
      for (const name of readdirSync(real))
        if (!excluded(name)) visit(join(source, name), join(target, name), [...parents, real])
      return
    }
    if (!info.isFile()) return
    mkdirSync(dirname(target), { recursive: true, mode: 0o700 })
    try {
      if (/\.json$/i.test(source))
        writeFileSync(target, rewriteText(readFileSync(real, 'utf8'), paths))
      else copyFileSync(real, target)
    } catch (error) {
      // The live app replaces files by renaming, so one can disappear mid-copy.
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      totals.vanished++
      return
    }
    chmodSync(target, 0o600)
    totals.files++
    if (mentions(readFileSync(target), paths)) {
      if (/\.json$/i.test(target)) fail('A copied record still points at the source.')
      // Documents are bound to a saved hash. They hold no path the app writes to.
      totals.unchangedMentions++
    }
  }
  for (const path of readByApp) visit(join(from, path), join(to, path), [])
  return totals
}

const quote = (name: string) => '"' + name.replaceAll('"', '""') + '"'

function tableNames(db: Database) {
  return db
    .query<{ name: string }, []>(
      "select name from sqlite_master where type='table' and name not like 'sqlite_%' order by name",
    )
    .all()
    .map((row) => row.name)
}

function rewriteDatabase(db: Database, paths: Rewrites) {
  for (const table of tableNames(db)) {
    const columns = db
      .query<{ name: string }, []>(`pragma table_info(${quote(table)})`)
      .all()
      .map(({ name }) => quote(name))
    if (!columns.length) continue
    // Most tables hold no path at all. One look at each says so, instead of ten updates for
    // every column and form of a path. Every update below needs the old path in the text.
    const holds = db.query<unknown, [string]>(
      `select 1 from ${quote(table)} where ${columns
        .map((column) => `(typeof(${column})='text' and instr(${column},?1))`)
        .join(' or ')} limit 1`,
    )
    const found = paths.filter(([old]) => holds.get(old))
    if (found.length) for (const column of columns) rewriteColumn(db, quote(table), column, found)
  }
}

function rewriteColumn(db: Database, table: string, column: string, paths: Rewrites) {
  for (const [old, next] of paths) {
    for (const end of ends)
      db.query(
        `update ${table} set ${column}=replace(${column},?1,?2)
           where typeof(${column})='text' and instr(${column},?1)`,
      ).run(old + end, next + end)
    db.query(
      `update ${table} set ${column}=substr(${column},1,length(${column})-length(?1))||?2
         where typeof(${column})='text' and substr(${column},-length(?1))=?1`,
    ).run(old, next)
  }
}

const shell = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'"

export async function previewData(fromArg: string, toArg: string, databaseArg?: string) {
  process.umask(0o077)
  const { from, to } = checkFolders(fromArg, toArg)
  const source = resolve(databaseArg ?? join(from, '.pikku-runtime/dev.db'))
  if (!existsSync(source))
    fail('No database at ' + source + '. Name the live database file with --database.')

  // Build beside the destination and swap at the end, so a failure leaves no partial copy.
  mkdirSync(dirname(to), { recursive: true })
  const building = join(dirname(to), '.' + basename(to) + '-' + randomUUID())
  mkdirSync(building, { mode: 0o700 })
  try {
    const data = join(building, 'data')
    mkdirSync(data, { mode: 0o700 })
    const marker = JSON.stringify({ madeBy: 'preview:data', created: new Date().toISOString() })
    writeFileSync(join(building, previewMarker), marker)
    writeFileSync(join(data, previewMarker), marker)

    const live = jobApplierPaths(from)
    const copied = jobApplierPaths(to)
    const paths = rewrites([
      [from, to],
      [resolve(fromArg), to],
      // Saved paths are resolved ones, so follow a private folder that is itself a link.
      ...(['local', 'opportunities', 'applier'] as const)
        .filter((name) => existsSync(live[name]))
        .map((name) => [realpathSync(live[name]), copied[name]] as const),
    ])
    const file = join(data, 'pikku.db')
    await copyDatabase(realpathSync(source), file)
    const runtime = (await loadSqliteRuntime()).open(file)
    let applied: string[]
    try {
      ;({ applied } = await migrate(new SqliteMigrationExecutor(runtime), migrations))
    } finally {
      runtime.close()
    }
    const db = new Database(file)
    let counts: [string, number][]
    try {
      rewriteDatabase(db, paths)
      // The live app's main thread is not the copy's.
      db.exec('update job_applier_main_thread set assistant=null, thread=null, automation=null')
      // Drop the old text from free pages too.
      db.exec('vacuum; pragma wal_checkpoint(truncate); pragma journal_mode=delete')
      const check = db.query<{ integrity_check: string }, []>('pragma integrity_check').get()
      if (check?.integrity_check !== 'ok') fail('The copied database failed its integrity check.')
      counts = tableNames(db).map((name) => [
        name,
        db.query<{ total: number }, []>(`select count(*) total from ${quote(name)}`).get()!.total,
      ])
    } finally {
      db.close()
    }
    if (mentions(readFileSync(file), paths)) fail('The copied database still points at the source.')

    const files = copyFiles(from, building, paths)
    const settings = [
      ['JOB_APPLIER_PREVIEW', '1'],
      ['JOB_APPLIER_ROOT', shell(to)],
      ['PIKKU_DATA_DIR', shell(join(to, 'data'))],
      ['PIKKU_DATABASE_FILE', shell(join(to, 'data/pikku.db'))],
      ['JOB_APPLIER_RUNTIME_DB', shell(join(to, 'data/pikku.db'))],
    ].map(([name, value]) => name + '=' + value)
    const secrets = ['BETTER_AUTH_SECRET', 'PIKKU_CONTENT_SIGNING_KEY'].map(
      (name) => name + '=' + shell(randomBytes(32).toString('base64')),
    )
    writeFileSync(join(building, 'preview.env'), [...settings, ...secrets, ''].join('\n'))

    let bytes = 0
    const measure = (folder: string) => {
      chmodSync(folder, 0o700)
      for (const entry of readdirSync(folder, { withFileTypes: true })) {
        const path = join(folder, entry.name)
        if (entry.isDirectory()) measure(path)
        else {
          chmodSync(path, 0o600)
          bytes += statSync(path).size
        }
      }
    }
    measure(building)
    // Checked again: the folder may have changed while the copy was made.
    checkFolders(fromArg, toArg)
    rmSync(to, { recursive: true, force: true })
    renameSync(building, to)
    return { to, source, applied, counts, files, bytes, settings }
  } finally {
    rmSync(building, { recursive: true, force: true })
  }
}

function argument(name: string) {
  const at = process.argv.indexOf('--' + name)
  const value = at < 0 ? undefined : process.argv[at + 1]
  return value?.startsWith('--') ? undefined : value
}

async function main() {
  const from = argument('from')
  const to = argument('to')
  if (!from || !to)
    fail('Use: bun run preview:data --from <checkout> --to <folder> [--database <file>]')
  const made = await previewData(from, to, argument('database'))
  const width = Math.max(...made.counts.map(([name]) => name.length))
  console.log(
    [
      'Copied to ' + made.to,
      'Database read from ' + made.source,
      '',
      'Rows per table',
      ...made.counts.map(([name, total]) => '  ' + name.padEnd(width) + '  ' + total),
      '',
      'Migrations applied to the copy: ' + made.applied.length,
      'Files copied: ' + made.files.files,
      'Links outside the private folders, skipped: ' + made.files.skippedLinks,
      'Files that changed during the copy, skipped: ' + made.files.vanished,
      'Documents that mention the source folder, left as they are: ' + made.files.unchangedMentions,
      'Total size: ' + (made.bytes / 1024 / 1024).toFixed(1) + ' MB',
      '',
      'Settings for the app',
      ...made.settings,
      '',
      'These are also in ' + join(made.to, 'preview.env') + ', with a new sign-in secret and a new',
      'file-signing key made for this copy. Saved sign-ins, file links and encrypted secrets from',
      'the live app do not work in the copy.',
    ].join('\n'),
  )
}
if (import.meta.main)
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : 'The copy failed.')
    process.exitCode = 1
  })
