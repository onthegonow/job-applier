// bun run release:mac <run> [--notes <file>] [--replace-key] [--dry-run <folder>]
//
// Takes the unsigned app that GitHub built in <run>, signs and notarizes it with the
// keys on this Mac, and offers it to Early. `--dry-run` signs with no certificate and
// with a throwaway key, skips Apple, and keeps the result in a folder. `--replace-key` is for
// a lost or stolen updater key: copies people have now cannot install such a release.
import {
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readSync,
  closeSync,
  readdirSync,
  rmSync,
  symlinkSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { chooseBucket } from './release/bucket.ts'
import { checkBuild, run, sha256, sourceOf, tryServer, type Run } from './release/build.ts'
import { checkNext, commitInUse, publish } from './release/publish.ts'
import { checkSignature } from './release/signature.ts'

if (process.platform !== 'darwin') throw new Error('A release is signed on the owner’s Mac.')
const replaceKey = process.argv.includes('--replace-key')
const { bucket, rest, dryRun } = chooseBucket(
  process.argv.slice(2).filter((argument) => argument !== '--replace-key'),
)
const at = rest.indexOf('--notes')
const notes = at === -1 ? '' : readFileSync(rest[at + 1] ?? '', 'utf8').trim()
const [id = ''] = at === -1 ? rest : rest.toSpliced(at, 2)
if (!/^\d+$/.test(id)) throw new Error('Give the number of a “Build Mac app” run.')

const root = resolve(import.meta.dirname, '..')
const tauri = join(root, 'node_modules/.bin/tauri')
const work = mkdtempSync(join(tmpdir(), 'job-applier-release-'))
const say = (text: string) => console.log(`• ${text}`)
const secret = (service: string) =>
  run('/usr/bin/security', ['find-generic-password', '-s', service, '-w'])

/** Every program inside the app, innermost first, without the app's own. */
function nested(app: string) {
  const main = run('/usr/bin/plutil', [
    ...['-extract', 'CFBundleExecutable', 'raw'],
    join(app, 'Contents/Info.plist'),
  ])
  return readdirSync(join(app, 'Contents'), { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name))
    .filter((path) => path !== join(app, 'Contents/MacOS', main) && isProgram(path))
    .toSorted((a, b) => b.length - a.length)
}
function isProgram(path: string) {
  const start = Buffer.alloc(4)
  const file = openSync(path, 'r')
  readSync(file, start, 0, 4, 0)
  closeSync(file)
  return ['cffaedfe', 'cafebabe', 'cafebabf'].includes(start.toString('hex'))
}

function sign(path: string, entitlements?: string) {
  run('/usr/bin/codesign', [
    ...['--force', '--options', 'runtime'],
    ...(entitlements ? ['--entitlements', entitlements] : []),
    ...(dryRun ? ['--sign', '-'] : ['--timestamp', '--sign', 'Developer ID Application']),
    path,
  ])
}

/** Sends a file to Apple, waits, and fastens the answer to `target`. */
function notarize(file: string, target: string) {
  if (dryRun) return
  const answer = JSON.parse(
    run('/usr/bin/xcrun', [
      ...['notarytool', 'submit', file, '--wait', '--output-format', 'json'],
      ...['--keychain-profile', 'job-applier-notary'],
    ]),
  ) as { status: string; id: string }
  if (answer.status !== 'Accepted')
    throw new Error(
      `Apple did not accept it: ${answer.status}. See: xcrun notarytool log ${answer.id} --keychain-profile job-applier-notary`,
    )
  run('/usr/bin/xcrun', ['stapler', 'staple', target])
}

/** The updater key. It is read from the Keychain and given to the signer only. */
function updaterKey(publicKey: string) {
  if (!dryRun)
    return {
      publicKey,
      env: {
        TAURI_SIGNING_PRIVATE_KEY: secret('job-applier-updater-key'),
        TAURI_SIGNING_PRIVATE_KEY_PASSWORD: secret('job-applier-updater-password'),
      },
    }
  const file = join(work, 'throwaway')
  run(tauri, ['signer', 'generate', '--ci', '--password', 'throwaway', '--write-keys', file])
  return {
    publicKey: readFileSync(file + '.pub', 'utf8'),
    env: {
      TAURI_SIGNING_PRIVATE_KEY: readFileSync(file, 'utf8'),
      TAURI_SIGNING_PRIVATE_KEY_PASSWORD: 'throwaway',
    },
  }
}

try {
  say(`Downloading the app from run ${id}`)
  const fields = 'headSha,conclusion,workflowName'
  const found = JSON.parse(run('gh', ['run', 'view', id, '--json', fields])) as Run
  run('gh', ['run', 'download', id, '--name', 'job-applier-mac', '--dir', work])
  const manifest = checkBuild(found, work)
  run('git', ['fetch', '--quiet', 'origin', manifest.commit])
  const source = dryRun ? { version: manifest.version, publicKey: '' } : sourceOf(manifest.commit)
  const { version } = source
  if (manifest.version !== version) throw new Error('The app and its source differ in version.')
  checkNext(bucket, version, manifest.commit)
  // Checked by the copies people have now. It differs from this commit's own key only in
  // the release that changes the key.
  const inUse = dryRun || replaceKey ? null : commitInUse(bucket, 'early')
  if (inUse) run('git', ['fetch', '--quiet', 'origin', inUse])
  const trustedKey = inUse ? sourceOf(inUse).publicKey : source.publicKey

  say(`Signing ${version}`)
  const unpacked = join(work, 'app')
  run('/usr/bin/ditto', ['-x', '-k', join(work, manifest.file), unpacked])
  const app = join(unpacked, 'Job Applier.app')
  const server = join(app, 'Contents/MacOS/pikku-server')
  const programs = nested(app)
  if (!programs.includes(server)) throw new Error('The app has no server in it.')
  for (const path of programs)
    sign(path, path === server ? join(root, 'release/server.entitlements') : undefined)
  sign(app)
  run('/usr/bin/codesign', ['--verify', '--deep', '--strict', app])
  // A signed server that cannot run or open its database fails here and not on someone's Mac.
  await tryServer(server, join(app, 'Contents/Resources/db/sqlite'), version)

  say('Waiting for Apple. This can take a few minutes')
  const zip = join(work, 'notarize.zip')
  run('/usr/bin/ditto', ['-c', '-k', '--keepParent', app, zip])
  notarize(zip, app)

  say('Making the update and the disk image from the notarized app')
  const archive = join(work, 'app.tar.gz')
  // Without this, tar adds a `._` file for each extended attribute and breaks the seal.
  run('/usr/bin/tar', ['-czf', archive, '-C', unpacked, basename(app)], { COPYFILE_DISABLE: '1' })
  const { publicKey, env } = updaterKey(trustedKey)
  run(tauri, ['signer', 'sign', '--app-version', version, archive], env)
  const signature = readFileSync(archive + '.sig', 'utf8').trim()
  checkSignature({ file: archive, signature, publicKey, version })

  const image = join(work, 'app.dmg')
  const contents = join(work, 'image')
  mkdirSync(contents)
  run('/usr/bin/ditto', [app, join(contents, basename(app))])
  symlinkSync('/Applications', join(contents, 'Applications'))
  run('/usr/bin/hdiutil', [
    ...['create', '-volname', 'Job Applier', '-srcfolder', contents],
    ...['-format', 'UDZO', '-quiet', image],
  ])
  sign(image)
  notarize(image, image)

  say(dryRun ? `Writing to ${dryRun}` : 'Uploading, then offering it to Early')
  publish(
    bucket,
    {
      version,
      notes,
      date: new Date().toISOString(),
      signature,
      sha256: sha256(archive),
      commit: manifest.commit,
    },
    { archive, image },
  )
  say(`${version} is offered to Early. For everyone: bun run release:promote ${version}`)
} finally {
  rmSync(work, { recursive: true, force: true })
}
