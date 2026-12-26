// Builds an unsigned Job Applier.app. Pikku's order: compile the server, which
// installs it as the app's sidecar, then build the Tauri shell around it.
import { $ } from 'bun'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'

if (process.platform !== 'darwin') throw new Error('The Mac app can only be built on macOS.')
// The commands below inherit this.
// oxlint-disable-next-line node/no-process-env, no-restricted-properties
process.env.PATH = `${join(homedir(), '.cargo/bin')}:${process.env.PATH}`

await $`bun run build`
// Pikku scans for a bundle and can pick the previous root-dist as its input.
await $`rm -rf ${resolve('.deploy/standalone/root-dist')}`
await $`bunx --bun pikku deploy plan -p standalone`
await $`bun scripts/hide-build-paths.mjs`
await $`bunx --bun pikku deploy apply -p standalone --runtime bun --from-plan`
await $`bunx tauri build --bundles app`.cwd('apps/app')
console.log(resolve('apps/app/src-tauri/target/release/bundle/macos/Job Applier.app'))
