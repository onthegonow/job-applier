// Signs the Mac app for distribution, from the inside out, with the hardened runtime.
//   bun scripts/sign-mac.mjs libraries   before the server is compiled around them
//   bun scripts/sign-mac.mjs app [path]  after `tauri build`; also checks the result
// It uses the Developer ID in the login keychain and nothing else.
import { Glob } from 'bun'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

export const team = 'XWW34782F3'
export const builtApp = resolve('apps/app/src-tauri/target/release/bundle/macos/Job Applier.app')

function run(command, timeout) {
  const result = Bun.spawnSync(command, { timeout, stdout: 'pipe', stderr: 'pipe' })
  const output = result.stdout.toString() + result.stderr.toString()
  if (result.exitedDueToTimeout)
    throw new Error(
      `${command[0]} did not finish. macOS may be asking to use the signing key: run this again and click Allow.`,
    )
  if (!result.success) throw new Error(`${command.join(' ')}\n${output}`)
  return output
}

/** The one valid Developer ID certificate of our team, by fingerprint. */
function identity() {
  const listed = run(['/usr/bin/security', 'find-identity', '-v', '-p', 'codesigning'])
  const found = listed
    .split('\n')
    .filter((line) => line.includes('"Developer ID Application: ') && line.includes(`(${team})"`))
    .map((line) => line.trim().split(' ')[1])
  if (!found.length) throw new Error(`No Developer ID Application certificate for team ${team}.`)
  return found[0]
}

export function sign(path, ...extra) {
  run(['/usr/bin/codesign', '--force', '--timestamp', '--sign', identity(), ...extra, path], 60_000)
}

/** Fails unless `path` has our Developer ID, a timestamp and, for programs, the hardened runtime. */
export function checkSignature(path, hardened = true) {
  run(['/usr/bin/codesign', '--verify', '--strict', path])
  const details = run(['/usr/bin/codesign', '-dvv', path])
  for (const wanted of [
    'Authority=Developer ID Application: ',
    `TeamIdentifier=${team}`,
    'Timestamp=',
    ...(hardened ? ['(runtime)'] : []),
  ])
    if (!details.includes(wanted)) throw new Error(`${path} has no ${wanted}\n${details}`)
}

/** Every Mach-O file in the app, the deepest first. */
export function programs(app) {
  const magic = new Set(['cffaedfe', 'cafebabe', 'cafebabf'])
  return [...new Glob('**/*').scanSync({ cwd: app, dot: true })]
    .map((name) => join(app, name))
    .filter((path) => magic.has(run(['/usr/bin/xxd', '-p', '-l', '4', path]).trim()))
    .sort((a, b) => b.split('/').length - a.split('/').length)
}

/**
 * The server unpacks two native libraries beside its database. The hardened runtime
 * only loads them if our team signed them, so they are signed before Bun compiles
 * them in. That spares the server the right to load anyone's libraries.
 */
function signLibraries() {
  const folder = resolve('.deploy/standalone/root/sqlite-extensions')
  const names = [...new Glob('*.dylib').scanSync({ cwd: folder })]
  if (!names.length) throw new Error('Run `pikku deploy plan -p standalone` first.')
  for (const name of names) sign(join(folder, name))
}

/** Starts the signed server on an empty database, where a refused library would fail. */
export function checkServer(app) {
  const data = mkdtempSync(join(tmpdir(), 'job-applier-signed-'))
  try {
    const result = Bun.spawnSync([join(app, 'Contents/MacOS/pikku-server'), 'db', 'migrate'], {
      cwd: data,
      timeout: 60_000,
      env: {
        HOME: data,
        PIKKU_DATA_DIR: data,
        JOB_APPLIER_ROOT: data,
        PIKKU_MIGRATIONS_DIR: join(app, 'Contents/Resources/db/sqlite'),
        BETTER_AUTH_SECRET: 'synthetic-check-secret-of-at-least-32-bytes',
        PIKKU_CONTENT_SIGNING_KEY: 'synthetic-check-signing-key-of-32-bytes',
      },
    })
    if (!result.success || !existsSync(join(data, 'pikku.db')))
      throw new Error(`The signed server does not run.\n${result.stdout}${result.stderr}`)
    const unpacked = [...new Glob('**/*.dylib').scanSync({ cwd: data, dot: true })]
    if (!unpacked.length) throw new Error('The server unpacked no libraries.')
    for (const name of unpacked) checkSignature(join(data, name), false)
  } finally {
    rmSync(data, { recursive: true, force: true })
  }
}

export function signApp(app = builtApp) {
  const main = join(app, 'Contents/MacOS/job-applier')
  const server = join(app, 'Contents/MacOS/pikku-server')
  for (const path of programs(app)) {
    if (path === main) continue
    const entitlements =
      path === server ? ['--entitlements', resolve('scripts/mac-server.entitlements')] : []
    sign(path, '--options', 'runtime', ...entitlements)
  }
  // Signs the main program too, and seals everything above.
  sign(app, '--options', 'runtime')
  run(['/usr/bin/codesign', '--verify', '--deep', '--strict', app])
  for (const path of programs(app)) checkSignature(path)
  checkServer(app)
}

if (import.meta.main) {
  const [what, path] = process.argv.slice(2)
  if (what === 'libraries') signLibraries()
  else if (what === 'app') signApp(path && resolve(path))
  else throw new Error('Use `libraries` or `app [path]`.')
}
