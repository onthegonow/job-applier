// Builds, signs and checks the Mac app, and puts it in a DMG to drag to Applications.
//   bun run package:dmg            the whole build
//   bun run package:dmg --no-build an app that `package-mac.mjs --signed` already built
// It sends nothing to Apple except the request for a signing timestamp. See docs/mac-release.md.
import { $ } from 'bun'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import project from '../package.json' with { type: 'json' }
import { leaks } from './check-mac-privacy.mjs'
import { channel } from './release/channel.ts'
import { builtApp, checkSignature, sign, signApp } from './sign-mac.mjs'

export const dmg = resolve(`.deploy/mac/${channel.file}-${project.version}-arm64.dmg`)

if (import.meta.main) {
  if (!process.argv.includes('--no-build')) await $`bun scripts/package-mac.mjs --signed`
  await signApp()
  const found = leaks()
  if (found.length) throw new Error(`Personal details in the app:\n${found.join('\n')}`)

  const stage = mkdtempSync(join(tmpdir(), 'job-applier-dmg-'))
  try {
    await $`/usr/bin/ditto ${builtApp} ${join(stage, channel.name + '.app')}`
    await $`ln -s /Applications ${join(stage, 'Applications')}`
    await $`mkdir -p ${resolve('.deploy/mac')} && rm -f ${dmg}`
    // Plain hdiutil: Tauri's own DMG step drives Finder windows to arrange the icons.
    await $`/usr/bin/hdiutil create -volname ${channel.name} -srcfolder ${stage} -fs HFS+ -format UDZO ${dmg}`.quiet()
  } finally {
    rmSync(stage, { recursive: true, force: true })
  }
  sign(dmg)
  checkSignature(dmg, false)
  await $`/usr/bin/hdiutil verify ${dmg}`.quiet()
  console.log(`${dmg}\nSigned, not notarized. Notarize with: bun run notarize:mac`)
}
