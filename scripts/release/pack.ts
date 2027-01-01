// bun scripts/release/pack.ts <folder>
//
// The last step of a build, on GitHub and on this Mac: puts the unsigned app in <folder>, with a
// manifest of its commit and checksum that `release:mac` checks.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { run, sha256, type Manifest } from './build.ts'
import { channelName, channels } from './channel.ts'

if (import.meta.main) {
  const out = process.argv[2]
  if (!out) throw new Error('Give a folder.')
  const channel = channelName()
  const app = `apps/app/src-tauri/target/release/bundle/macos/${channels[channel].name}.app`
  const file = 'job-applier-unsigned.zip'
  mkdirSync(out, { recursive: true })
  run('/usr/bin/ditto', ['-c', '-k', '--keepParent', resolve(app), join(out, file)])
  const manifest: Manifest = {
    commit: run('git', ['rev-parse', 'HEAD']),
    version: (JSON.parse(readFileSync('package.json', 'utf8')) as { version: string }).version,
    file,
    sha256: sha256(join(out, file)),
    ...(channel === 'release' ? {} : { channel }),
  }
  writeFileSync(join(out, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n')
}
