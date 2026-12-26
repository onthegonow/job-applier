// bun run release:promote <version> — offers Everyone the files Early already has.
import { chooseBucket } from './release/bucket.ts'
import { promote } from './release/publish.ts'

const { bucket, rest } = chooseBucket(process.argv.slice(2))
const [version = ''] = rest
promote(bucket, version)
console.log(`Everyone is now offered ${version}.`)
