// The tests that only a Mac can run: the shell's, those that CI skips or runs another way on Linux,
// and the background browser on a real Chrome. `release:mac` asks for them before it signs. A pass is
// kept by commit and never asked for twice.
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { run } from './build.ts'
import { inNewCheckout } from './checkout.ts'

const passes = join(homedir(), 'Library/Caches/job-applier-build/mac-tests-passed')
const lines = (text: string) => text.split('\n').filter(Boolean)
const kept = (file: string) => (existsSync(file) ? lines(readFileSync(file, 'utf8')) : [])

export const hasPassed = (commit: string, file = passes) => kept(file).includes(commit)

/** Keeps the newest 50. */
export function keepPass(commit: string, file = passes) {
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, [...kept(file), commit].slice(-50).join('\n') + '\n')
}

/** These test the packaged app or a real update, and have commands of their own. */
const packaged = /^scripts\/(mac-app|mac-pdf|update-e2e)\.test\.ts$/
/**
 * The test files of `folder` that do something else on a Mac, apart from the real browser's: they say
 * so themselves, or what they test does.
 */
export function macTests(folder: string) {
  const found = run('git', [
    ...['-C', folder, 'grep', '-lE', 'darwin|/lib/(data-lock|awake)', '--'],
    ...['packages/functions/test/*.test.ts', 'scripts/*.test.ts', 'apps/app/test/*.test.*'],
  ])
  return lines(found).filter((file) => !packaged.test(file))
}

/** Throws when a test was skipped: one that did not run has not passed. */
export function checkNoneSkipped(output: string) {
  const skipped = lines(output).filter((line) => /^\(skip\)|^\s*[1-9]\d* skip$/.test(line))
  if (skipped.length) throw new Error(`Tests were skipped on this Mac:\n${skipped.join('\n')}`)
}

/** Ends when these tests have passed for `commit`, now or before. Throws when they fail. */
export function passHere(commit: string, say: (text: string) => void) {
  if (hasPassed(commit)) return say('The tests that need a Mac already passed for this commit')
  say('Running the tests that need a Mac')
  const bun = process.execPath
  inNewCheckout(commit, (source, step) => {
    step([bun, '--bun', 'node_modules/.bin/pikku', 'all'])
    // First, and by itself: Chrome can stall while the machine is busy, and then little is lost.
    checkNoneSkipped(step([bun, 'run', 'test:browser']))
    const shell = 'apps/app/src-tauri'
    // Tauri's build wants the server to exist. An empty one will do.
    mkdirSync(join(source, shell, 'binaries'), { recursive: true })
    closeSync(openSync(join(source, shell, 'binaries/pikku-server-aarch64-apple-darwin'), 'a'))
    step(['cargo', 'test', '--locked', '--lib'], shell)
    checkNoneSkipped(
      step([
        ...[bun, '--no-env-file', 'test', '--parallel=4', '--timeout', '60000'],
        ...['--preload', './packages/functions/test/lib/fixtures/unit-setup.ts'],
        ...macTests(source).map((file) => `./${file}`),
      ]),
    )
  })
  keepPass(commit)
}
