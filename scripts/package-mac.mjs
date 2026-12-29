// Builds Job Applier.app, unsigned. `bun run package:dmg` signs it and makes the DMG. Pikku's order: compile the server, which
// installs it as the app's sidecar, then build the Tauri shell around it.
// With --local it uses what an earlier build left, for `rc:refresh`.
// With JOB_APPLIER_CHANNEL=rc it builds the release candidate, and with `dev` only a window for
// `bun run dev:live`, signed for this Mac. See release/channel.ts.
import { $ } from 'bun'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { buildSqlite } from './mac-sqlite.mjs'
import { channel, channels } from './release/channel.ts'
import { builtApp, sign } from './sign-mac.mjs'

if (process.platform !== 'darwin') throw new Error('The Mac app can only be built on macOS.')
const local = process.argv.includes('--local')
// The commands below inherit this.
// oxlint-disable-next-line node/no-process-env, no-restricted-properties
process.env.PATH = `${join(homedir(), '.cargo/bin')}:${process.env.PATH}`
// Rust writes source paths into its panic messages. The separator allows spaces.
// oxlint-disable-next-line node/no-process-env, no-restricted-properties
process.env.CARGO_ENCODED_RUSTFLAGS = `--remap-path-prefix=${homedir()}=/build`
if (local) {
  // Compiles only the Rust that changed. The profile of a release stays as it is.
  // oxlint-disable-next-line node/no-process-env, no-restricted-properties
  process.env.CARGO_PROFILE_RELEASE_INCREMENTAL = 'true'
  // oxlint-disable-next-line node/no-process-env, no-restricted-properties
  process.env.CARGO_PROFILE_RELEASE_CODEGEN_UNITS = '256'
}
const buildWindow = () => $`bunx tauri build --bundles app ${channel.config}`.cwd('apps/app')

if (channel === channels.dev) {
  await buildWindow()
  try {
    // macOS keeps the permission to notify for as long as the signature stays the same.
    sign(builtApp, { hardened: true })
  } catch (error) {
    console.warn(`Signed for this Mac only: ${error.message}`)
    sign(builtApp, { adHoc: true })
  }
  console.log(builtApp)
  process.exit()
}

// oxlint-disable-next-line node/no-process-env, no-restricted-properties
process.env.PIKKU_SQLITE_LIBRARY = await buildSqlite({ reuse: local })

await $`bun run build`
// Pikku scans for a bundle and can pick the previous root-dist as its input.
await $`rm -rf ${resolve('.deploy/standalone/root-dist')}`
await $`bunx --bun pikku deploy plan -p standalone`
await $`bun scripts/hide-build-paths.mjs`
if (process.argv.includes('--signed')) await $`bun scripts/sign-mac.mjs libraries`
// The app and its plugins run this program as Bun (BUN_BE_BUN). One compiled ahead of time cannot be.
await $`PIKKU_COMPILE_AOT=0 bunx --bun pikku deploy apply -p standalone --runtime bun --from-plan`
await buildWindow()
console.log(builtApp)
