// bun run release:promote <version> [--replace-key] — offers Everyone the files Early already has.
import { chooseBucket } from './release/bucket.ts'
import { run, sourceOf } from './release/build.ts'
import { promote } from './release/publish.ts'

const { bucket, rest } = chooseBucket(
  process.argv.slice(2).filter((argument) => argument !== '--replace-key'),
)
const [version = ''] = rest
const keyOf = (commit: string) => {
  run('git', ['fetch', '--quiet', 'origin', commit])
  return sourceOf(commit).publicKey
}
promote(bucket, version, process.argv.includes('--replace-key') ? null : keyOf)
console.log(`Everyone is now offered ${version}.`)
