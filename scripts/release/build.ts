import { spawn, spawnSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { previewMarker } from '../../packages/functions/src/lib/preview.ts'
import { channels, type ChannelName } from './channel.ts'

/** Written by `.github/workflows/build-mac.yml` beside the app it built. */
export type Manifest = {
  commit: string
  version: string
  file: string
  sha256: string
  /** Only a release candidate says so. */
  channel?: string
}
export type Run = { headSha: string; conclusion: string; workflowName: string }

export const workflow = 'Build Mac app'
export const placeholderKey = 'REPLACE_WITH_THE_UPDATER_PUBLIC_KEY'

/** Runs a program and gives what it printed. A failure stops the release. */
export function run(
  program: string,
  args: string[],
  env?: Record<string, string>,
  /** Runs it there, and with nothing in its environment but `env`. */
  folder?: string,
) {
  const result = spawnSync(program, args, {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    env: folder ? env : { ...process.env, ...env },
    cwd: folder,
  })
  // The arguments can name a key, so only the program is said.
  if (result.status !== 0)
    throw new Error(
      `${program} ${args[0] ?? ''} failed.\n${result.stdout ?? ''}${result.stderr ?? result.error}`,
    )
  // Bun's tests report on the error output.
  return (folder ? result.stdout + result.stderr : result.stdout).trim()
}

export const sha256 = (file: string) =>
  createHash('sha256').update(readFileSync(file)).digest('hex')

/** Inside a release candidate: the file that names the commit it was built from. */
export const commitFile = 'Contents/Resources/build-commit'
/** Where a finished release candidate is kept, from the root of the checkout. */
export const candidateImage = (version: string, commit: string) =>
  `.deploy/mac/${channels.rc.file}-${version}-${commit.slice(0, 7)}.dmg`

/** Throws unless the folder holds the app that this run built from its commit. */
export function checkBuild(found: Run, folder: string, channel: ChannelName = 'release') {
  if (found.workflowName !== workflow || found.conclusion !== 'success')
    throw new Error(`That is not a successful run of “${workflow}”.`)
  return checkPackage(found.headSha, folder, channel)
}

/** Throws unless the folder holds the whole app, built from `commit` for this channel. */
export function checkPackage(commit: string, folder: string, channel: ChannelName) {
  const manifest = JSON.parse(readFileSync(join(folder, 'manifest.json'), 'utf8')) as Manifest
  if (manifest.commit !== commit)
    throw new Error(`The app was built from another commit, not from ${commit}.`)
  if ((manifest.channel ?? 'release') !== channel)
    throw new Error(`That build is the ${manifest.channel ?? 'release'} and not the ${channel}.`)
  if (!/^[\w.-]+$/.test(manifest.file)) throw new Error('The manifest names a strange file.')
  if (sha256(join(folder, manifest.file)) !== manifest.sha256)
    throw new Error('The app does not match its checksum.')
  return manifest
}

/** The version and updater key of a commit, read from git and not from the download. */
export function sourceOf(
  commit: string,
  show = (path: string) => run('git', ['-C', import.meta.dirname, 'show', path]),
) {
  const { version } = JSON.parse(show(`${commit}:package.json`)) as { version: string }
  const config = JSON.parse(show(`${commit}:apps/app/src-tauri/tauri.macos.conf.json`)) as {
    plugins: { updater: { pubkey: string } }
  }
  const publicKey = config.plugins.updater.pubkey
  if (publicKey === placeholderKey)
    throw new Error('This commit has no updater key yet. See docs/mac-release.md, step 2.')
  return { version, publicKey }
}

/**
 * Runs a signed server on an empty database and stops it. `version` alone proves little: it
 * answers before the server loads the SQLite libraries it carries, which signing can break.
 */
export async function tryServer(server: string, migrations: string, version: string) {
  const place = mkdtempSync(join(tmpdir(), 'job-applier-signed-'))
  const data = join(place, 'data')
  mkdirSync(data)
  // As a preview it can send nothing, and it only starts as one with this marker.
  writeFileSync(join(data, previewMarker), '{}')
  const port = 17_630
  const env = {
    PATH: '/usr/bin:/bin',
    HOME: place,
    HOST: '127.0.0.1',
    PORT: String(port),
    FRONTEND_URL: `http://127.0.0.1:${port}`,
    PIKKU_DATA_DIR: data,
    JOB_APPLIER_ROOT: data,
    PIKKU_DATABASE_FILE: join(data, 'pikku.db'),
    PIKKU_MIGRATIONS_DIR: migrations,
    JOB_APPLIER_PREVIEW: '1',
    BETTER_AUTH_SECRET: randomUUID() + randomUUID(),
    PIKKU_CONTENT_SIGNING_KEY: randomUUID() + randomUUID(),
  }
  const once = (...args: string[]) => {
    const result = spawnSync(server, args, { cwd: data, env, encoding: 'utf8' })
    if (result.status !== 0)
      throw new Error(
        `The signed server cannot run “${args.join(' ')}”.\n${result.stdout ?? ''}${result.stderr ?? result.error}`,
      )
    return result.stdout.trim().split('\n').at(-1)?.trim()
  }
  try {
    if (once('version') !== version) throw new Error('The signed server says another version.')
    once('db', 'migrate')
    once('backup', join(place, 'copy.db'))
    const child = spawn(server, [], { cwd: data, env })
    let said = ''
    let ended = false
    const read = (chunk: Buffer) => void (said += chunk.toString())
    child.stdout.on('data', read)
    child.stderr.on('data', read)
    child.on('error', () => (ended = true))
    child.on('exit', () => (ended = true))
    const ready = () => said.includes('pikku: ready on http://')
    for (let tries = 0; tries < 600 && !ready() && !ended; tries++) await Bun.sleep(100)
    child.kill('SIGKILL')
    if (!ready()) throw new Error(`The signed server does not start.\n${said.slice(-3000)}`)
  } finally {
    rmSync(place, { recursive: true, force: true })
  }
}
