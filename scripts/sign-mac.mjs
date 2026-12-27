// Signs the Mac app for distribution, from the inside out, with the hardened runtime.
//   bun scripts/sign-mac.mjs libraries   before the server is compiled around them
//   bun scripts/sign-mac.mjs app [path]  after `tauri build`; also checks the result
// It uses the Developer ID in the login keychain and nothing else.
import { Glob } from 'bun'
import { join, resolve } from 'node:path'
import { tryServer } from './release/build.ts'
import { channel } from './release/channel.ts'

export const team = 'XWW34782F3'
export const builtApp = resolve(
  `apps/app/src-tauri/target/release/bundle/macos/${channel.name}.app`,
)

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

export function sign(path, { adHoc = false, hardened = false, entitlements } = {}) {
  run(
    [
      ...['/usr/bin/codesign', '--force'],
      ...(adHoc ? ['--sign', '-'] : ['--timestamp', '--sign', identity()]),
      ...(hardened ? ['--options', 'runtime'] : []),
      ...(entitlements ? ['--entitlements', entitlements] : []),
      path,
    ],
    60_000,
  )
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

/**
 * Signs `app` from the inside out and checks it. `entitlements` are the server's.
 * `adHoc` signs with no certificate, to try a release out.
 */
export async function signApp(
  app = builtApp,
  { entitlements = join(import.meta.dirname, 'mac-server.entitlements'), adHoc = false } = {},
) {
  const server = join(app, 'Contents/MacOS/pikku-server')
  const nested = programs(app).filter((path) => !path.endsWith('/Contents/MacOS/job-applier'))
  if (!nested.includes(server)) throw new Error('The app has no server in it.')
  for (const path of nested)
    sign(path, { adHoc, hardened: true, entitlements: path === server && entitlements })
  // Signs the main program too, and seals everything above.
  sign(app, { adHoc, hardened: true })
  run(['/usr/bin/codesign', '--verify', '--deep', '--strict', app])
  if (!adHoc) for (const path of programs(app)) checkSignature(path)
  await checkServer(app)
}

/** A signed server that cannot run or load its libraries fails here and not on someone's Mac. */
export function checkServer(app) {
  const version = run([
    ...['/usr/bin/plutil', '-extract', 'CFBundleShortVersionString', 'raw'],
    join(app, 'Contents/Info.plist'),
  ]).trim()
  const contents = join(app, 'Contents')
  return tryServer(
    join(contents, 'MacOS/pikku-server'),
    join(contents, 'Resources/db/sqlite'),
    version,
  )
}

if (import.meta.main) {
  const [what, path] = process.argv.slice(2)
  if (what === 'libraries') signLibraries()
  else if (what === 'app') await signApp(path && resolve(path))
  else throw new Error('Use `libraries` or `app [path]`.')
}
