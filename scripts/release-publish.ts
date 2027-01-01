// bun run release:publish <folder> [--notes <file>] [--replace-key] [--dry-run <folder>]
//
// Offers the files that `release:mac` signed, tested and kept in <folder> to Early, which is what every
// installed copy gets. It builds and signs nothing, and refuses a file that is not the tested one.
import { readFileSync } from 'node:fs'
import { chooseBucket } from './release/bucket.ts'
import { run, sourceOf } from './release/build.ts'
import { checkOnMain } from './release/checkout.ts'
import { checkNotarized, filesIn, keyInUse, readFinished } from './release/finished.ts'
import { publish } from './release/publish.ts'
import { checkSignature } from './release/signature.ts'

const replaceKey = process.argv.includes('--replace-key')
const { bucket, rest, dryRun } = chooseBucket(
  process.argv.slice(2).filter((text) => text !== '--replace-key'),
)
const at = rest.indexOf('--notes')
const notes = at === -1 ? '' : readFileSync(rest[at + 1] ?? '', 'utf8').trim()
const [folder, ...more] = at === -1 ? rest : rest.toSpliced(at, 2)
if (!folder || more.length) throw new Error('Give the folder that `release:mac` named.')

const { version, commit, builtBy, signature, ...finished } = readFinished(folder)
const files = filesIn(folder)
if (finished.dryRun !== Boolean(dryRun))
  throw new Error(
    finished.dryRun ? 'That was a dry run. It is never published.' : 'That is a real release.',
  )
run('git', ['fetch', '--quiet', 'origin', '+refs/heads/main:refs/remotes/origin/main'])
checkOnMain(commit)
if (!dryRun) {
  const own = sourceOf(commit).publicKey
  const publicKey = replaceKey ? own : keyInUse(bucket, own)
  checkSignature({ file: files.archive, signature, publicKey, version })
  checkNotarized(files.image, true)
}
console.log(
  `• Publishing ${version} from ${commit.slice(0, 7)}, built by ${builtBy}\n  update      ${finished.archive}\n  disk image  ${finished.image}`,
)
const date = new Date().toISOString()
publish(bucket, { version, notes, date, signature, sha256: finished.archive, commit }, files)
console.log(
  dryRun
    ? `• Written to ${dryRun}`
    : `• ${version} is out: installed copies update to it by themselves.`,
)
