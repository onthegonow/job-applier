// bun run release:mac <run> [--notes <file>] [--replace-key] [--dry-run <folder>]
// bun run release:mac <run> --rc
//
// Takes the unsigned app that GitHub built in <run>, signs and notarizes it with the
// keys on this Mac, and offers it to Early, which is what every installed copy gets. `--dry-run` signs with no certificate and
// with a throwaway key, skips Apple, and keeps the result in a folder. `--replace-key` is for
// a lost or stolen updater key: copies people have now cannot install such a release.
// `--rc` signs and notarizes a release candidate and leaves its disk image in .deploy/mac. It never
// speaks to the update server and needs no updater key.
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { leaks } from './check-mac-privacy.mjs'
import { chooseBucket } from './release/bucket.ts'
import { channels } from './release/channel.ts'
import {
  candidateImage,
  checkBuild,
  commitFile,
  run,
  sha256,
  sourceOf,
  type Run,
} from './release/build.ts'
import { checkNext, commitInUse, publish } from './release/publish.ts'
import { checkSignature } from './release/signature.ts'
import { sign, signApp } from './sign-mac.mjs'

if (process.platform !== 'darwin') throw new Error('A release is signed on the owner’s Mac.')
const candidate = process.argv.includes('--rc')
const channel = channels[candidate ? 'rc' : 'release']
const replaceKey = process.argv.includes('--replace-key')
const given = process.argv.slice(2).filter((text) => text !== '--replace-key' && text !== '--rc')
if (candidate && given.length !== 1)
  throw new Error('A release candidate takes the number of its run and --rc, nothing else.')
// A candidate gets no way to reach the update server.
const { bucket, rest, dryRun } = candidate
  ? { bucket: null, rest: given, dryRun: null }
  : chooseBucket(given)
const at = rest.indexOf('--notes')
const notes = at === -1 ? '' : readFileSync(rest[at + 1] ?? '', 'utf8').trim()
const [id = ''] = at === -1 ? rest : rest.toSpliced(at, 2)
if (!/^\d+$/.test(id)) throw new Error('Give the number of a “Build Mac app” run.')

const root = resolve(import.meta.dirname, '..')
const tauri = join(root, 'node_modules/.bin/tauri')
const work = mkdtempSync(join(tmpdir(), 'job-applier-release-'))
const adHoc = Boolean(dryRun)
const say = (text: string) => console.log(`• ${text}`)
const secret = (service: string) =>
  run('/usr/bin/security', ['find-generic-password', '-s', service, '-w'])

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
  run('gh', ['run', 'download', id, '--name', channel.artifact, '--dir', work])
  const manifest = checkBuild(found, work, candidate ? 'rc' : 'release')
  run('git', ['fetch', '--quiet', 'origin', manifest.commit])
  const source = dryRun ? { version: manifest.version, publicKey: '' } : sourceOf(manifest.commit)
  const { version } = source
  if (manifest.version !== version) throw new Error('The app and its source differ in version.')
  if (bucket) checkNext(bucket, version, manifest.commit)
  // Checked by the copies people have now. It differs from this commit's own key only in
  // the release that changes the key.
  const inUse = !bucket || dryRun || replaceKey ? null : commitInUse(bucket, 'early')
  if (inUse) run('git', ['fetch', '--quiet', 'origin', inUse])
  const trustedKey = inUse ? sourceOf(inUse).publicKey : source.publicKey

  say(`Signing ${version}`)
  const unpacked = join(work, 'app')
  run('/usr/bin/ditto', ['-x', '-k', join(work, manifest.file), unpacked])
  const app = join(unpacked, channel.name + '.app')
  const personal = leaks(app)
  if (personal.length) throw new Error(`Personal details in the app:\n${personal.join('\n')}`)
  // Under the signature, so `rc:refresh` can tell which commit is installed.
  if (candidate) writeFileSync(join(app, commitFile), manifest.commit + '\n')
  await signApp(app, { adHoc, entitlements: join(root, 'release/server.entitlements') })

  say('Waiting for Apple. This can take a few minutes')
  const zip = join(work, 'notarize.zip')
  run('/usr/bin/ditto', ['-c', '-k', '--keepParent', app, zip])
  notarize(zip, app)

  const archive = join(work, 'app.tar.gz')
  let signature = ''
  if (bucket) {
    say('Making the update from the notarized app')
    // Without this, tar adds a `._` file for each extended attribute and breaks the seal.
    run('/usr/bin/tar', ['-czf', archive, '-C', unpacked, basename(app)], {
      COPYFILE_DISABLE: '1',
    })
    const { publicKey, env } = updaterKey(trustedKey)
    run(tauri, ['signer', 'sign', '--app-version', version, archive], env)
    signature = readFileSync(archive + '.sig', 'utf8').trim()
    checkSignature({ file: archive, signature, publicKey, version })
  }

  say('Making the disk image from the notarized app')
  const image = join(work, 'app.dmg')
  const contents = join(work, 'image')
  mkdirSync(contents)
  run('/usr/bin/ditto', [app, join(contents, basename(app))])
  symlinkSync('/Applications', join(contents, 'Applications'))
  run('/usr/bin/hdiutil', [
    ...['create', '-volname', channel.name, '-srcfolder', contents],
    ...['-format', 'UDZO', '-quiet', image],
  ])
  sign(image, { adHoc })
  notarize(image, image)

  if (bucket) {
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
    say(`${version} is out: installed copies update to it by themselves.`)
  } else {
    const kept = join(root, candidateImage(version, manifest.commit))
    mkdirSync(dirname(kept), { recursive: true })
    copyFileSync(image, kept)
    say(`The release candidate is ready. Nothing was uploaded.\n${kept}`)
  }
} finally {
  rmSync(work, { recursive: true, force: true })
}
