import { runMacPdfScript, runRenderer } from '../lib/preview-guard.js'
import { previewMode, refuseInPreview } from '../lib/preview.js'
import { focusScript } from './focus-application.js'
import { macPdfScript } from './mac-pdf-script.js'
import { UnprocessableContentError } from '#pikku/error'
import { chatGptApp } from '../providers/adapters/apps.js'
import { MissingPostingError, PostingArchiveError } from './missing-posting.js'
// The local desktop adapter keeps existing private JSON, HTML and PDF paths
// compatible with files on this Mac and resolves the workspace before services start.
import { execFile, spawn } from 'node:child_process'
import { readdir, readFile, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import type { Readable, Writable } from 'node:stream'
import { promisify } from 'node:util'
import { createHash, randomUUID } from 'node:crypto'
import {
  closeSync,
  existsSync,
  fstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import lockfile from 'proper-lockfile'

export type JobApplierPaths = {
  root: string
  local: string
  opportunities: string
  applier: string
}

export type Region = 'EU' | 'US'

export type JobRecord = {
  company: string
  title: string
  url: string
  review?: {
    age?: string
    pay?: string | null
    market?: string
    location?: string
    companySources?: import('./scout.schemas.js').PostingReview['companySources']
  }
  /** Where it is, as the person said it. */
  location?: string
  /** The person described it, and no page of it was saved. */
  told?: boolean
  /** The person asked for a cover letter before any application form was read. */
  coverLetter?: boolean
  versions: { path: string; saved: string }[]
}

export function jobApplierPaths(root?: string): JobApplierPaths {
  root = resolve(
    root || process.env.JOB_APPLIER_ROOT || fileURLToPath(new URL('../../../../', import.meta.url)),
  )
  return {
    root,
    local: join(root, 'local'),
    opportunities: join(root, 'outputs/opportunity-scout'),
    applier: join(root, 'outputs/job-applier'),
  }
}

/** When a file was last written, in milliseconds. */
export const savedAt = (path: string) => Math.round(statSync(path).mtimeMs)

export function digest(data: string | Buffer): string {
  return createHash('sha256').update(data).digest('hex')
}

export function readJson<T>(path: string, fallback?: T): T {
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as T
  } catch (error) {
    if (fallback !== undefined && (error as NodeJS.ErrnoException).code === 'ENOENT')
      return fallback
    throw error
  }
}

/** The original editor used sorted JSON with ASCII escaping only for cover letters. */
export function fingerprint(value: unknown, asciiOnly = false): string {
  const stringify = (item: unknown): string => {
    if (Array.isArray(item)) return '[' + item.map(stringify).join(', ') + ']'
    if (item && typeof item === 'object') {
      return (
        '{' +
        Object.entries(item)
          .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
          .map(([key, inner]) => JSON.stringify(key) + ': ' + stringify(inner))
          .join(', ') +
        '}'
      )
    }
    const encoded = JSON.stringify(item)
    if (encoded === undefined) throw new Error('Cannot fingerprint non-JSON data.')
    return encoded
  }
  const json = stringify(value)
  // Process UTF-16 code units separately to match escaped surrogate pairs.
  return digest(
    asciiOnly
      ? json.replace(
          /[\u007f-\uffff]/g,
          (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'),
        )
      : json,
  )
}

export function writePrivate(path: string, data: Buffer | string): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
  const temporary = join(dirname(path), '.' + randomUUID() + '.tmp')
  try {
    writeFileSync(temporary, data, { mode: 0o600, flag: 'wx' })
    renameSync(temporary, path)
  } finally {
    rmSync(temporary, { force: true })
  }
}

/**
 * A descriptor to lock with `flock`. Node opens files close-on-exec, so programs
 * this process starts do not keep the lock.
 */
export function openLockFile(path: string): number {
  mkdirSync(dirname(path), { recursive: true })
  return openSync(path, 'a')
}

/** Moves one of the app's own files, such as into a history folder. */
export function movePrivate(path: string, to: string): void {
  mkdirSync(dirname(to), { recursive: true, mode: 0o700 })
  renameSync(path, to)
}

export function archiveLetterPdf(folder: string, file: string, version: string): void {
  const history = join(folder, 'letter-history')
  mkdirSync(history, { recursive: true, mode: 0o700 })
  renameSync(file, join(history, version + '.pdf'))
}

export function writeJson(path: string, value: unknown): void {
  writePrivate(path, JSON.stringify(value, null, 2))
}

export async function lockedApplication<T>(folder: string, f: () => T | Promise<T>): Promise<T> {
  mkdirSync(folder, { recursive: true, mode: 0o700 })
  // Lock the directory with a distinct lease file. Interrupted processes leave
  // a reclaimable lease, and live long-running Chromium renders keep it fresh.
  const release = await lockfile.lock(folder, {
    lockfilePath: join(folder, '.pikku-application.lock'),
    stale: 10_000,
    retries: { retries: 22, minTimeout: 250, maxTimeout: 1_000 },
  })
  try {
    return await f()
  } finally {
    await release()
  }
}

export function validateJobId(id: string): void {
  if (!/^\d{1,32}$/.test(id)) throw new Error('Use the numeric LinkedIn job ID.')
}

export function applicationFolder(id: string, paths = jobApplierPaths()): string {
  validateJobId(id)
  return join(paths.local, 'applications', id)
}

export function loadCatalog(paths = jobApplierPaths()): Record<string, JobRecord> {
  return readJson(join(paths.opportunities, 'jobs.json'), {})
}

export function loadJob(id: string, paths = jobApplierPaths()): JobRecord {
  validateJobId(id)
  const job = loadCatalog(paths)[id]
  if (!job) throw new MissingPostingError()
  return job
}

export function latestVersion(job: JobRecord): JobRecord['versions'][number] {
  const version = job.versions.at(-1)
  if (!version) throw new MissingPostingError()
  return version
}

export function within(path: string, directory: string): boolean {
  const rel = relative(directory, path)
  return rel !== '' && !isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep)
}

export function archivePath(id: string, job: JobRecord, paths = jobApplierPaths()): string {
  validateJobId(id)
  const path = resolve(paths.opportunities, latestVersion(job).path)
  const scope = join(paths.opportunities, 'archive', id)
  if (dirname(path) !== scope || !path.endsWith('.html') || !existsSync(path)) {
    throw new PostingArchiveError()
  }
  const real = realpathSync(path)
  if (real !== join(realpathSync(paths.opportunities), 'archive', id, path.split(sep).at(-1)!)) {
    throw new PostingArchiveError()
  }
  return real
}

/** Refuses a job whose posting is not saved, before anything is started for it. */
export const assertPosting = (id: string, paths = jobApplierPaths()) =>
  void archivePath(id, loadJob(id, paths), paths)

const regions: Readonly<Record<string, Region>> = {
  Berlin: 'EU',
  Amsterdam: 'EU',
  Paris: 'EU',
  'EU remote': 'EU',
  'SF Bay Area': 'US',
  'US remote': 'US',
}

export function defaultRegion(job: JobRecord): Region | '' {
  const market = job.review?.market ?? ''
  if (Object.hasOwn(regions, market)) return regions[market]
  const location = [market, job.review?.location ?? job.location].filter(Boolean).join(' ')
  if (
    /\b(EU|European Union|Berlin|Paris|Amsterdam|Germany|France|Netherlands|Belgium|Luxembourg|Austria|Ireland|Italy|Spain|Portugal|Denmark|Sweden|Finland|Poland|Czechia|Greece|Romania|Hungary|Estonia|Latvia|Lithuania|Bulgaria|Croatia|Cyprus|Malta|Slovakia|Slovenia)\b/i.test(
      location,
    )
  )
    return 'EU'
  if (/\b(USA?|United States|San Francisco|Bay Area)\b/i.test(location)) return 'US'
  return ''
}

export function selectRegion(job: JobRecord, explicit?: Region): Region {
  const region = explicit ?? defaultRegion(job)
  if (region !== 'US' && region !== 'EU')
    throw new Error('Choose the US or EU résumé for this location.')
  return region
}

export const pathExists = existsSync
export const realPath = realpathSync
export const readPrivate = (path: string): Buffer => readFileSync(path)

/** Removes one of the app's own files or folders, if it is there. */
export const removePrivate = (path: string) => rmSync(path, { recursive: true, force: true })

const packaged = /^\.|^node_modules$|^Library$|\.(?:app|bundle|framework|photoslibrary)$/i

/**
 * The person's own files in `folders` and three levels below, by name. It opens no file, follows
 * no link and leaves out the app's own folder. Folders macOS keeps closed are named.
 */
export async function personalFiles(
  folders: string[],
  wanted: (name: string) => boolean,
  own: string,
) {
  const files: { path: string; modifiedMs: number }[] = []
  const unreadable: string[] = []
  const waiting = folders.map((path) => ({ path, depth: 0 }))
  // A large disk must not keep the person waiting. The nearest folders are looked at first.
  for (let looked = 0; waiting.length && looked < 4000; looked++) {
    const { path, depth } = waiting.shift()!
    const entries = await readdir(path, { withFileTypes: true }).catch(
      (error: { code?: string }) => {
        if (!depth && error.code !== 'ENOENT') unreadable.push(path)
        return []
      },
    )
    for (const entry of entries) {
      const each = join(path, entry.name)
      if (entry.isDirectory()) {
        if (depth < 3 && each !== own && !packaged.test(entry.name))
          waiting.push({ path: each, depth: depth + 1 })
      } else if (entry.isFile() && !entry.name.startsWith('.') && wanted(entry.name)) {
        const seen = await stat(each).catch(() => null)
        if (seen) files.push({ path: each, modifiedMs: seen.mtimeMs })
      }
    }
  }
  return { files, unreadable }
}

/** Reads one file the person named by its full path, or null. `~` is their home folder. */
export async function readPersonalFile(path: string, home: string, maxBytes: number) {
  const full = path.replace(/^~(?=\/)/, home)
  if (!isAbsolute(full)) return null
  try {
    const seen = await stat(full)
    return seen.isFile() && seen.size <= maxBytes ? await readFile(full) : null
  } catch {
    return null
  }
}

export const chromiumOverride = () => process.env.PRINT_CHROMIUM
// Set only for the renderer a preview starts. Pages are always printed offline;
// this also keeps the browser's own requests on the Mac.
export const chromiumArgs = () =>
  process.env.JOB_APPLIER_RENDER_OFFLINE ? ['--host-resolver-rules=MAP * ~NOTFOUND'] : []

export function documentStem(name?: string): string {
  return (
    name
      ?.trim()
      .replace(/[^\p{L}\p{N}]+/gu, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 60) || 'Resume'
  )
}

// The packaged renderer needs real files for font data, PDF.js and Playwright.
// Run the shipped worker with the executable's own Bun runtime.
export function desktopPdf(request: import('./pdf-renderer.js').RenderRequest) {
  const packaged = join(dirname(process.execPath), 'pdf-renderer', 'worker.mjs')
  const bundled = existsSync(packaged)
  const bun = bundled ? process.execPath : process.env.JOB_APPLIER_RENDER_BUN
  if (!bun) return undefined
  const own = join(jobApplierPaths().root, 'packages/functions/src/job-applier/pdf-renderer.ts')
  // A copy of the data for development has no code beside it, so this checkout's renderer prints.
  const checkout = existsSync(own)
    ? own
    : fileURLToPath(new URL('./pdf-renderer.ts', import.meta.url))
  const renderer = bundled ? packaged : checkout
  return new Promise<Buffer>((resolve, reject) => {
    const child = (previewMode() ? runRenderer : execFile)(
      bun,
      ['--no-install', '--no-env-file', renderer],
      {
        cwd: dirname(renderer),
        encoding: 'buffer',
        env: {
          HOME: process.env.HOME,
          PATH: process.env.PATH,
          PRINT_CHROMIUM: chromiumOverride(),
          PLAYWRIGHT_BROWSERS_PATH: process.env.PLAYWRIGHT_BROWSERS_PATH,
          ...(bundled && { BUN_BE_BUN: '1' }),
          ...(previewMode() && { JOB_APPLIER_RENDER_OFFLINE: '1' }),
        },
        timeout: 45_000,
        maxBuffer: 16 * 1024 * 1024,
      },
      (error, output, stderr) => {
        if (error) {
          const message = stderr
            .toString()
            .match(
              /(?:The résumé (?:overflows|exceeds)|The PDF does not show|This exceeds one page|Shorten the contact)[^\n]*/,
            )?.[0]
          reject(
            message
              ? new UnprocessableContentError(message)
              : new Error(
                  'The PDF renderer failed. Check the renderer installation and Chromium path.',
                ),
          )
        } else if (
          !('measure' in request && request.measure) &&
          output.subarray(0, 4).toString('latin1') !== '%PDF'
        ) {
          reject(new Error('The PDF renderer returned an invalid document.'))
        } else resolve(output)
      },
    )
    child.stdin?.on('error', reject)
    child.stdin?.end(JSON.stringify(request))
  })
}

/**
 * This app's own program, and the files it carries for an assistant, each at its path in the
 * repository: beside the program in a packaged copy, or in a source checkout. No files in a copy
 * that was built without them.
 */
export function assistantTools(files: Record<string, string>, checkout: URL) {
  const program = process.execPath
  const all = Object.entries(files)
  const root = [
    join(dirname(program), '../Resources'),
    dirname(program),
    fileURLToPath(checkout),
  ].find((folder) => all.every(([, path]) => existsSync(join(folder, path))))
  return {
    program,
    files: root
      ? Object.fromEntries(
          all.map(([name, path]) => [name, readFileSync(join(root, path), 'utf8')]),
        )
      : null,
  }
}

/** What a folder holds. One that is not there holds nothing. */
export const listFolder = (path: string) => (existsSync(path) ? readdirSync(path) : [])

/** Runs the PDF script with `osascript`, which ships with macOS. */
export function runMacPdf(input: string, program = '/usr/bin/osascript') {
  const { HOME, TMPDIR, USER, LANG } = process.env
  return new Promise<{ output: Buffer; failed: boolean; log: string }>((resolve) => {
    const child = (previewMode() ? runMacPdfScript : execFile)(
      program,
      ['-l', 'JavaScript', '-e', macPdfScript],
      {
        encoding: 'buffer',
        env: { HOME, TMPDIR, USER, LANG },
        timeout: 45_000,
        killSignal: 'SIGKILL',
        maxBuffer: 16 * 1024 * 1024,
      },
      // A failed run can leave part of a document in `output`.
      (error, output, stderr) =>
        resolve({ output, failed: !!error, log: stderr.toString() || (error?.message ?? '') }),
    )
    // An early exit is reported above, with its reason.
    child.stdin?.on('error', () => {})
    child.stdin?.end(input)
  })
}

/** One start of an assistant's own program. `env` is all it gets beside the basics. */
export type ProgramCall = {
  binary: string
  args: string[]
  cwd: string
  env: Record<string, string | undefined>
}
function programOptions({ cwd, env }: ProgramCall) {
  refuseInPreview()
  const { HOME, USER, PATH, LANG, TMPDIR } = process.env
  return { cwd, env: { HOME, USER, PATH, LANG, TMPDIR, ...env } }
}

export const openProgram = (call: ProgramCall) =>
  spawn(call.binary, call.args, {
    ...programOptions(call),
    stdio: ['pipe', 'pipe', 'pipe'],
  })

/** The app's own browser. It is driven over its last two pipes, which nobody else can open. */
export const openBrowser = (binary: string, folder: string, args: readonly string[]) => {
  const options = programOptions({
    binary,
    args: [],
    cwd: jobApplierPaths().root,
    env: {},
  })
  mkdirSync(folder, { recursive: true, mode: 0o700 })
  const child = spawn(binary, ['--user-data-dir=' + folder, ...args], {
    ...options,
    stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'],
  })
  return child as typeof child & {
    stdio: [null, null, null, Writable, Readable]
  }
}

/** Runs it to its end. Throws when it fails or takes too long. */
export async function runProgram(call: ProgramCall, timeout: number) {
  await promisify(execFile)(call.binary, call.args, { ...programOptions(call), timeout })
}

export const warn = (message: string) => process.emitWarning(message)

export async function focusApplicationTab(target: string) {
  refuseInPreview()
  if (process.platform !== 'darwin' || !target || target.includes('[redacted]')) return false
  try {
    const url = new URL(target)
    if (url.protocol !== 'https:' || url.username || url.password) return false
    const { stdout } = await promisify(execFile)(
      '/usr/bin/osascript',
      ['-l', 'JavaScript', '-e', focusScript, target, trackerWindow()],
      { timeout: 30000, maxBuffer: 1024 },
    )
    return stdout.trim() === 'true'
  } catch {
    return false
  }
}

function localOrigin() {
  const origin = new URL(process.env.FRONTEND_URL || 'http://127.0.0.1:7104')
  if (origin.protocol !== 'http:' || !['localhost', '127.0.0.1'].includes(origin.hostname))
    throw new Error('Job Applier must run at a local address.')
  return origin.origin
}

/** Where the app's own pages are, in the window and in any browser on this Mac. */
export const appAddress = () => localOrigin() + '/app'

/** The pinned tab that marks the browser window kept for application forms. */
export const trackerWindow = () => appAddress() + '#job-applier-window'

export function localIntakeUrl(path: string) {
  return localOrigin() + (process.env.PIKKU_DATABASE_FILE ? path.slice(4) : path)
}

// CLI host settings stay at the local adapter boundary.
export const leadHost = () => ({
  args: process.argv.slice(2),
  thread: process.env[chatGptApp.threadVariable],
  environment: process.env as Record<string, string | undefined>,
  api: process.env.JOB_APPLIER_API ?? 'http://127.0.0.1:7104/api',
})

/** What detection may see of this Mac. */
export const machine = () => ({ env: process.env, home: homedir(), exists: existsSync })

/** A preview copy must not hand work to a desktop assistant. */
export const previewCopy = () => process.env.JOB_APPLIER_PREVIEW === '1'

/** The version of an installed Mac app, or null when it is absent or unreadable. */
export async function macAppVersion(app: string): Promise<string | null> {
  const info = join(app, 'Contents/Info.plist')
  try {
    const { stdout } = await promisify(execFile)(
      '/usr/bin/plutil',
      ['-extract', 'CFBundleShortVersionString', 'raw', info],
      { timeout: 5000, maxBuffer: 4096 },
    )
    return stdout.trim() || null
  } catch {
    return null
  }
}

const logBytes = 200_000
/** The end of the log the Mac app keeps beside the data. A server started by hand has none. */
export function serverLog(folder = process.env.PIKKU_DATA_DIR) {
  if (!folder) return ''
  try {
    const file = openSync(join(folder, process.env.JOB_APPLIER_LOG ?? 'server.log'), 'r')
    try {
      const { size } = fstatSync(file)
      const tail = Buffer.alloc(Math.min(size, logBytes))
      readSync(file, tail, 0, tail.length, size - tail.length)
      return tail.toString('utf8')
    } finally {
      closeSync(file)
    }
  } catch {
    return ''
  }
}

export function macVersion() {
  try {
    const plist = readFileSync('/System/Library/CoreServices/SystemVersion.plist', 'utf8')
    return /<key>ProductVersion<\/key>\s*<string>([\d.]+)<\/string>/.exec(plist)?.[1] ?? 'unknown'
  } catch {
    return 'unknown'
  }
}
