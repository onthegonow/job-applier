// The owner's part in the update test, as a program of its own: the test's stand-in address
// answers from the test's own process, which a waiting request would hold up.
//
//   bun scripts/update-e2e/offer.ts <origin> <names> release <version> <signature> <archive> <image>
//   bun scripts/update-e2e/offer.ts <origin> <names> off
//
// The owner token comes in JOB_APPLIER_UPDATES_TOKEN. `release` prints the new invite code.
import { ownerToken, serverBucket } from '../release/bucket.ts'
import { sha256 } from '../release/build.ts'
import { addInvite, turnOff } from '../release/invites.ts'
import { publish } from '../release/publish.ts'

const [origin = '', names = '', command, version = '', signature = '', archive = '', image = ''] =
  process.argv.slice(2)
const bucket = serverBucket(origin, ownerToken())
if (command === 'off') turnOff(bucket, names, 'Robin')
else {
  const about = { notes: 'Synthetic', date: '2026-12-26T00:00:00Z', commit: '0'.repeat(40) }
  publish(bucket, { version, signature, sha256: sha256(archive), ...about }, { archive, image })
  console.log(await addInvite(bucket, names, 'Robin', 'early'))
}
