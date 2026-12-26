import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

/** Written by `.github/workflows/build-mac.yml` beside the app it built. */
export type Manifest = { commit: string; version: string; file: string; sha256: string }
export type Run = { headSha: string; conclusion: string; workflowName: string }

export const workflow = 'Build Mac app'
export const placeholderKey = 'REPLACE_WITH_THE_UPDATER_PUBLIC_KEY'

/** Runs a program and gives what it printed. A failure stops the release. */
export function run(program: string, args: string[], env?: Record<string, string>) {
  const result = spawnSync(program, args, {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    // oxlint-disable-next-line node/no-process-env, no-restricted-properties
    env: { ...process.env, ...env },
  })
  // The arguments can name a key, so only the program is said.
  if (result.status !== 0)
    throw new Error(
      `${program} ${args[0] ?? ''} failed.\n${result.stdout ?? ''}${result.stderr ?? result.error}`,
    )
  return result.stdout.trim()
}

export const sha256 = (file: string) =>
  createHash('sha256').update(readFileSync(file)).digest('hex')

/** Throws unless the folder holds the app that this run built from its commit. */
export function checkBuild(found: Run, folder: string) {
  if (found.workflowName !== workflow || found.conclusion !== 'success')
    throw new Error(`That is not a successful run of “${workflow}”.`)
  const manifest = JSON.parse(readFileSync(join(folder, 'manifest.json'), 'utf8')) as Manifest
  if (manifest.commit !== found.headSha)
    throw new Error('The downloaded app was built from another commit than the run says.')
  if (!/^[\w.-]+$/.test(manifest.file)) throw new Error('The manifest names a strange file.')
  if (sha256(join(folder, manifest.file)) !== manifest.sha256)
    throw new Error('The downloaded app does not match its checksum.')
  return manifest
}

/** The version and updater key of a commit, read from git and not from the download. */
export function sourceOf(commit: string, show = (path: string) => run('git', ['show', path])) {
  const { version } = JSON.parse(show(`${commit}:package.json`)) as { version: string }
  const config = JSON.parse(show(`${commit}:apps/app/src-tauri/tauri.macos.conf.json`)) as {
    plugins: { updater: { pubkey: string } }
  }
  const publicKey = config.plugins.updater.pubkey
  if (publicKey === placeholderKey)
    throw new Error('This commit has no updater key yet. See docs/mac-release.md, step 2.')
  return { version, publicKey }
}
