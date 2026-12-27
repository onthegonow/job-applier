// The owner's part in the update test, as a program of its own: the test's stand-in address
// answers from the test's own process, which a waiting request would hold up.
//
//   bun scripts/update-e2e/offer.ts <origin> release <version> <signature> <archive> <image>
//
// The owner token comes in JOB_APPLIER_UPDATES_TOKEN.
import { ownerToken, serverBucket } from '../release/bucket.ts'
import { sha256 } from '../release/build.ts'
import { publish } from '../release/publish.ts'

const [origin = '', , version = '', signature = '', archive = '', image = ''] =
  process.argv.slice(2)
const about = { notes: 'Synthetic', date: '2026-12-26T00:00:00Z', commit: '0'.repeat(40) }
publish(
  serverBucket(origin, ownerToken()),
  { version, signature, sha256: sha256(archive), ...about },
  { archive, image },
)
