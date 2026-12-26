import {
  archiveKey,
  channelKey,
  imageKey,
  releaseKey,
  type Channel,
  type Pointer,
  type Release,
} from '../../release/layout.ts'
import { newerVersion, versionPattern } from '../../release/version.ts'
import { readJson, writeJson, type Bucket } from './bucket.ts'

const offered = (bucket: Bucket, channel: Channel) =>
  readJson<Pointer>(bucket, channelKey(channel))?.version ?? null

/** Moves a channel to a version, only ever forward. Doing it twice changes nothing. */
function advance(bucket: Bucket, channel: Channel, version: string) {
  const now = offered(bucket, channel)
  if (now === version) return
  if (now && !newerVersion(version, now))
    throw new Error(`${channel} already has ${now}. Versions only move forward.`)
  writeJson(bucket, channelKey(channel), { version } satisfies Pointer)
}

/** The commit of the version people have now, whose key their copy trusts. */
export function commitInUse(bucket: Bucket) {
  const version = offered(bucket, 'early')
  return version ? (readJson<Release>(bucket, releaseKey(version))?.commit ?? null) : null
}

/** Throws when this version cannot be released. Run it before the long work. */
export function checkNext(bucket: Bucket, version: string, commit: string) {
  if (!versionPattern.test(version)) throw new Error(`${version} is not a version like 1.2.3.`)
  const now = offered(bucket, 'early')
  if (now && now !== version && !newerVersion(version, now))
    throw new Error(`Early already has ${now}. Raise the version in package.json.`)
  const release = readJson<Release>(bucket, releaseKey(version))
  if (now === version) throw new Error(`${version} is already released.`)
  if (release && release.commit !== commit)
    throw new Error(`${version} was already uploaded from another commit. Raise the version.`)
}

/** Uploads a release and then offers it to Early. The pointer goes last. */
export function publish(
  bucket: Bucket,
  release: Release,
  files: { archive: string; image: string },
) {
  checkNext(bucket, release.version, release.commit)
  bucket.upload(archiveKey(release.version), files.archive, 'application/gzip')
  bucket.upload(imageKey(release.version), files.image, 'application/x-apple-diskimage')
  writeJson(bucket, releaseKey(release.version), release)
  advance(bucket, 'early', release.version)
}

/** Offers everyone the same files Early already has. */
export function promote(bucket: Bucket, version: string) {
  if (!versionPattern.test(version)) throw new Error('Give a version like 1.2.3.')
  const early = offered(bucket, 'early')
  if (!early || newerVersion(version, early) || !readJson(bucket, releaseKey(version)))
    throw new Error(`${version} has not been released to Early.`)
  advance(bucket, 'everyone', version)
}
