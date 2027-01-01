// A release's own checkout on this Mac. Each use gets a new one that is removed afterwards, so
// nothing of an earlier build, or of anyone's worktree, is in what it tests and builds.
import { spawnSync } from 'node:child_process'
import { mkdirSync, openSync, readFileSync, rmSync } from 'node:fs'
import { homedir, tmpdir, userInfo } from 'node:os'
import { dirname, join } from 'node:path'
import { run } from './build.ts'

// The privacy check looks for the name of the folder around a checkout, so that name is a short one.
const cache = join(homedir(), 'Library/Caches/job-applier-build/mac')

/** One release at a time has the checkout. Held until this command ends, however it ends. Call it once. */
export function holdCheckout(say: (text: string) => void, folder = cache) {
  mkdirSync(folder, { recursive: true })
  const file = openSync(join(folder, 'release.lock'), 'a')
  const lock = (...limit: string[]) =>
    spawnSync('/usr/bin/lockf', ['-s', ...limit, '3'], { stdio: ['ignore', 'pipe', 'pipe', file] })
      .status === 0
  if (lock('-t', '0')) return
  say('Another release is being made on this Mac. Waiting for it to end')
  if (!lock()) throw new Error('Could not wait for the other release.')
}

/** Throws unless `folder` holds exactly `commit`, with no change of its own. */
export function checkExact(folder: string, commit: string) {
  const head = run('git', ['-C', folder, 'rev-parse', 'HEAD'])
  if (head !== commit) throw new Error(`${folder} is on ${head}, not on ${commit}.`)
  const changes = run('git', ['-C', folder, 'status', '--porcelain'])
  if (changes) throw new Error(`${folder} has changes that are not in ${commit}:\n${changes}`)
}

/** Throws unless `commit` is on main, as the repository in `folder` knows it. */
export function checkOnMain(commit: string, folder = '.', main = 'origin/main') {
  const git = (...args: string[]) => run('git', ['-C', folder, ...args])
  if (git('merge-base', commit, main) !== commit)
    throw new Error(`${commit} is not on ${main}, and only that is released.`)
}

/** All that a build or a test is told of this Mac. No setting, token or key of the shell reaches it. */
export const cleanEnv = () => ({
  PATH: [
    join(homedir(), '.cargo/bin'),
    dirname(process.execPath),
    // Tauri's command line runs on it, as on GitHub.
    dirname(Bun.which('node') ?? '/usr/bin/node'),
    ...['/usr/bin', '/bin', '/usr/sbin', '/sbin'],
  ].join(':'),
  HOME: homedir(),
  USER: userInfo().username,
  TMPDIR: tmpdir(),
  LANG: 'en_US.UTF-8',
})

export type Step = (command: string[], folder?: string) => string

/** Installs `commit` in a new checkout and calls `work` with its folder and a way to run things in it. */
export function inNewCheckout(commit: string, work: (folder: string, step: Step) => void) {
  const source = join(cache, 'source')
  const step: Step = (command, folder = '.') => {
    try {
      return run(command[0]!, command.slice(1), cleanEnv(), join(source, folder))
    } catch (error) {
      throw new Error(`“${command.join(' ')}” failed for ${commit}.`, { cause: error })
    }
  }
  rmSync(source, { recursive: true, force: true })
  run('git', ['worktree', 'add', '--force', '--detach', source, commit])
  try {
    const { packageManager } = JSON.parse(readFileSync(join(source, 'package.json'), 'utf8')) as {
      packageManager: string
    }
    // It becomes the server's runtime.
    if (packageManager !== `bun@${process.versions.bun}`)
      throw new Error(
        `This commit needs ${packageManager}, and this is bun@${process.versions.bun}.`,
      )
    step([process.execPath, 'install', '--frozen-lockfile'])
    step([process.execPath, '--bun', 'node_modules/.bin/pikku', 'db', 'codegen'])
    work(source, step)
    checkExact(source, commit)
  } finally {
    run('git', ['worktree', 'remove', '--force', source])
  }
}
