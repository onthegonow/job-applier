// Builds the release candidate on this Mac, for `rc:refresh`. It works in one checkout of its own,
// so the packages, generated code and compiled Rust of the last build are used again, whichever
// worktree asks. See docs/mac-release.md.
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, openSync, realpathSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { commitFile, run } from './release/build.ts'
import { channels } from './release/channel.ts'
import { signApp } from './sign-mac.mjs'

const cache = join(homedir(), 'Library/Caches/job-applier-build/rc')
const source = join(cache, 'source')

/** Held until this command ends, however it ends. `wait` is called when another one has it. */
export function onlyOne(wait: () => void, folder = cache) {
  mkdirSync(folder, { recursive: true })
  const file = openSync(join(folder, 'refresh.lock'), 'a')
  const lock = (...limit: string[]) =>
    spawnSync('/usr/bin/lockf', ['-s', ...limit, '3'], { stdio: ['ignore', 'pipe', 'pipe', file] })
      .status === 0
  if (lock('-t', '0')) return
  wait()
  if (!lock()) throw new Error('Could not wait for the other refresh.')
}

/** Puts exactly `commit` in the build checkout. What git ignores stays: that is the cache. */
function checkOut(commit: string) {
  if (!existsSync(source)) {
    run('git', ['worktree', 'add', '--force', '--detach', source, commit])
    return
  }
  const shared = (...at: string[]) =>
    realpathSync(run('git', [...at, 'rev-parse', '--path-format=absolute', '--git-common-dir']))
  if (shared('-C', source) !== shared())
    throw new Error(`${source} belongs to another clone. Remove it, then try again.`)
  run('git', ['-C', source, 'checkout', '--quiet', '--force', '--detach', commit])
  run('git', ['-C', source, 'clean', '--quiet', '-fd'])
}

/** What the app gives its server is not passed on from this shell: it could name other data. */
const cleanEnv = () =>
  Object.fromEntries(
    Object.entries(process.env).filter(
      ([name]) => !/^(JOB_APPLIER_|PIKKU_|BETTER_AUTH_|(FRONTEND_URL|PORT|HOST)$)/.test(name),
    ),
  )

/** Builds and signs `commit`, and gives the path of the app. Whoever uses this Mac goes first. */
export async function buildHere(commit: string) {
  checkOut(commit)
  for (const args of [
    ['install', '--frozen-lockfile'],
    ['--bun', 'node_modules/.bin/pikku', 'db', 'codegen'],
    ['scripts/package-mac.mjs', '--signed', '--local'],
  ]) {
    const { status, stdout, stderr } = spawnSync(
      '/usr/bin/nice',
      ['-n', '10', process.execPath, ...args],
      {
        cwd: source,
        encoding: 'utf8',
        env: { ...cleanEnv(), JOB_APPLIER_CHANNEL: 'rc' },
        maxBuffer: 64 * 1024 * 1024,
      },
    )
    if (status !== 0) throw new Error(`bun ${args.join(' ')} failed.\n${stdout}${stderr}`)
  }
  const app = join(source, `apps/app/src-tauri/target/release/bundle/macos/${channels.rc.name}.app`)
  // Under the signature, so the installed app says which commit it is from.
  writeFileSync(join(app, commitFile), commit + '\n')
  await signApp(app)
  return app
}
