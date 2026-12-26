// Sends the signed DMG to Apple's notary service and attaches its answer:
//   bun run notarize:mac
// The owner runs this. It uses the keychain profile below, which the owner makes
// once, and stops without it. See docs/mac-release.md.
import { $ } from 'bun'
import { existsSync } from 'node:fs'
import { dmg } from './package-dmg.mjs'
import { checkSignature } from './sign-mac.mjs'

const profile = 'job-applier-notary'

if (!existsSync(dmg)) throw new Error('There is no DMG yet. Run `bun run package:dmg` first.')
checkSignature(dmg, false)
// Asks Apple for past submissions, which uploads nothing.
const ready = await $`xcrun notarytool history --keychain-profile ${profile}`.quiet().nothrow()
if (ready.exitCode !== 0) {
  console.error(
    `The DMG is signed but not notarized: the keychain profile ${profile} is missing or not accepted.\n` +
      `Make it once with:\n  xcrun notarytool store-credentials ${profile} --team-id XWW34782F3`,
  )
  process.exit(1)
}
await $`xcrun notarytool submit ${dmg} --keychain-profile ${profile} --wait`
await $`xcrun stapler staple ${dmg}`
await $`xcrun stapler validate ${dmg}`
await $`/usr/sbin/spctl --assess --type open --context context:primary-signature --verbose=2 ${dmg}`
