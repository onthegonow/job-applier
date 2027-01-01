// bun run release:mac <run> | --local [--replace-key] [--dry-run <folder>]
// bun run release:mac <run> --rc
//
// Makes a release and stops: takes the unsigned app that GitHub built in <run>, signs and notarizes it
// with the keys on this Mac, tests the finished files and keeps them in .deploy/mac with their
// checksums. `bun run release:publish <folder>` then offers exactly those files to everyone.
// The commit is the one this checkout is on. `--local` builds it here, for when GitHub has no runner.
// `--dry-run` signs with no certificate and with a throwaway key, skips Apple, and keeps the result
// in a folder. `--replace-key` is for a lost or stolen updater key: copies people have now cannot
// install such a release. `--rc` signs and notarizes a release candidate and leaves its disk image in
// .deploy/mac. Nothing here sends anything to the update server.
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
  checkPackage,
  run,
  sourceOf,
  type Run,
} from './release/build.ts'
import { checkExact, checkOnMain, holdCheckout } from './release/checkout.ts'
import { checksHere, confirm } from './release/checks.ts'
import { keepFinished, keyInUse, testFinished } from './release/finished.ts'
import { buildHere } from './release/mac-build.ts'
import { passHere } from './release/mac-tests.ts'
import { checkNext } from './release/publish.ts'
import { checkSignature } from './release/signature.ts'
import { sign, signApp } from './sign-mac.mjs'

if (process.platform !== 'darwin') throw new Error('A release is signed on the owner’s Mac.')
const candidate = process.argv.includes('--rc')
const channel = channels[candidate ? 'rc' : 'release']
const replaceKey = process.argv.includes('--replace-key')
const local = process.argv.includes('--local')
const given = process.argv
  .slice(2)
  .filter((text) => !['--replace-key', '--rc', '--local'].includes(text))
if (candidate && (local || given.length !== 1))
  throw new Error('A release candidate takes the number of its run and --rc, nothing else.')
// A candidate gets no way to reach the update server.
const { bucket, rest, dryRun } = candidate
  ? { bucket: null, rest: given, dryRun: null }
  : chooseBucket(given)
const [id = '', ...more] = rest
if (more.length || (local ? id : !/^\d+$/.test(id)))
  throw new Error('Give the number of a “Build Mac app” run, or --local and no number.')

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

/** What GitHub built, or the same made here. */
function unsigned() {
  if (local) {
    const commit = run('git', ['rev-parse', 'HEAD'])
    say(`Building ${commit.slice(0, 7)} on this Mac, not on GitHub`)
    buildHere(commit, work)
    return checkPackage(commit, work, 'release')
  }
  say(`Downloading the app that GitHub built in run ${id}`)
  const fields = 'headSha,conclusion,workflowName'
  const found = JSON.parse(run('gh', ['run', 'view', id, '--json', fields])) as Run
  run('gh', ['run', 'download', id, '--name', channel.artifact, '--dir', work])
  return checkBuild(found, work, candidate ? 'rc' : 'release')
}

/** Ends when every test has passed for the commit of this checkout. Throws when one did not. */
async function checkSource() {
  const commit = run('git', ['rev-parse', 'HEAD'])
  checkExact(root, commit)
  run('git', ['fetch', '--quiet', 'origin', '+refs/heads/main:refs/remotes/origin/main'])
  checkOnMain(commit)
  const { version } = sourceOf(commit)
  if (bucket) checkNext(bucket, version, commit)
  say(`Checking what GitHub tested for ${version}, commit ${commit.slice(0, 7)}`)
  await confirm(commit, () => checksHere(commit))
  holdCheckout(say)
  passHere(commit, say)
  return commit
}

try {
  process.chdir(root)
  const tested = candidate ? null : await checkSource()
  const manifest = unsigned()
  if (tested && manifest.commit !== tested)
    throw new Error(`That run built ${manifest.commit}. Check out that commit first.`)
  run('git', ['fetch', '--quiet', 'origin', manifest.commit])
  const source = sourceOf(manifest.commit)
  const { version } = source
  if (manifest.version !== version) throw new Error('The app and its source differ in version.')
  const publicKey =
    bucket && !dryRun && !replaceKey ? keyInUse(bucket, source.publicKey) : source.publicKey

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
    const key = updaterKey(publicKey)
    run(tauri, ['signer', 'sign', '--app-version', version, archive], key.env)
    signature = readFileSync(archive + '.sig', 'utf8').trim()
    checkSignature({ file: archive, signature, publicKey: key.publicKey, version })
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
    say('Testing the finished app, from both files')
    await testFinished({ archive, image, work, notarized: !dryRun })
    const folder = join(
      dryRun ? resolve(dryRun) : join(root, '.deploy/mac'),
      `${version}-${manifest.commit.slice(0, 7)}`,
    )
    const builtBy = local ? 'this Mac' : `GitHub, run ${id}`
    const finished = keepFinished(
      folder,
      { version, commit: manifest.commit, builtBy, signature, dryRun: Boolean(dryRun) },
      { archive, image },
    )
    say(
      `${version} is ready and nothing was published. Built by ${builtBy}.\n  update      ${finished.archive}\n  disk image  ${finished.image}\nTo offer exactly these files: bun run release:publish "${folder}" --notes <file>${dryRun ? ` --dry-run "${dryRun}"` : ''}`,
    )
  } else {
    const kept = join(root, candidateImage(version, manifest.commit))
    mkdirSync(dirname(kept), { recursive: true })
    copyFileSync(image, kept)
    say(`The release candidate is ready. Nothing was uploaded.\n${kept}`)
  }
} finally {
  rmSync(work, { recursive: true, force: true })
}
