// The two files of a release after signing: tested here, kept with their checksums, and published
// later as they are.
import { spawn, spawnSync } from 'node:child_process'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { join, resolve } from 'node:path'
import type { Bucket } from './bucket.ts'
import { run, sha256, sourceOf } from './build.ts'
import { channels } from './channel.ts'
import { cleanEnv } from './checkout.ts'
import { commitInUse } from './publish.ts'

export type Finished = {
  version: string
  commit: string
  builtBy: string
  signature: string
  /** The checksums. */
  archive: string
  image: string
  /** Signed with no certificate and a throwaway key, so it is never published. */
  dryRun: boolean
}
const record = 'finished.json'
export const filesIn = (folder: string) => ({
  archive: join(folder, 'app.tar.gz'),
  image: join(folder, 'app.dmg'),
})

/** Keeps the files. The record goes last, so a folder without one is not a release. */
export function keepFinished(
  folder: string,
  release: Omit<Finished, 'archive' | 'image'>,
  files: { archive: string; image: string },
) {
  rmSync(folder, { recursive: true, force: true })
  mkdirSync(folder, { recursive: true })
  const kept = filesIn(folder)
  copyFileSync(files.archive, kept.archive)
  copyFileSync(files.image, kept.image)
  const finished: Finished = {
    ...release,
    archive: sha256(files.archive),
    image: sha256(files.image),
  }
  writeFileSync(join(folder, record), JSON.stringify(finished, null, 2) + '\n')
  return finished
}

/** The release in `folder`. Throws unless both files are the ones that were tested. */
export function readFinished(folder: string) {
  const file = join(folder, record)
  if (!existsSync(file)) throw new Error(`${folder} holds no finished release.`)
  const finished = JSON.parse(readFileSync(file, 'utf8')) as Finished
  for (const [name, path] of Object.entries(filesIn(folder)))
    if (sha256(path) !== finished[name as 'archive' | 'image'])
      throw new Error(`${path} is not the file that was tested. Nothing was published.`)
  return finished
}

/** The updater key that the copies people have now trust, or `own` before the first release. It
 * differs from a commit's own key only in the release that changes the key. */
export function keyInUse(
  bucket: Bucket,
  own: string,
  fetch = (commit: string) => void run('git', ['fetch', '--quiet', 'origin', commit]),
) {
  const commit = commitInUse(bucket, 'early')
  if (!commit) return own
  fetch(commit)
  return sourceOf(commit).publicKey
}

/** Throws unless macOS would open this on any Mac. */
export function checkNotarized(path: string, image = false) {
  const how = image ? ['-t', 'open', '--context', 'context:primary-signature'] : []
  const result = spawnSync('/usr/sbin/spctl', ['-a', '-vv', ...how, path], { encoding: 'utf8' })
  // It answers on the error output, also when all is well.
  if (result.status !== 0 || !result.stderr.includes('source=Notarized Developer ID'))
    throw new Error(`macOS does not see ${path} as notarized.\n${result.stderr}`)
}

async function until(done: () => Promise<boolean>, seconds: number) {
  for (const end = Date.now() + seconds * 1000; Date.now() < end; await Bun.sleep(200))
    if (await done()) return true
  return false
}

/**
 * Opens the app as a new person would, in a home folder of its own and on a free port, and quits it.
 * A port in its environment makes it an app apart from the installed one: see settings.rs and
 * lib.rs. Its window opens on the second display and does not take the focus.
 */
export async function tryApp(app: string, home: string) {
  const probe = Bun.listen({ hostname: '127.0.0.1', port: 0, socket: { data() {} } })
  const { port } = probe
  probe.stop(true)
  mkdirSync(home)
  // Tauri starts no server for an app that is reached through a link, as the temporary folder is.
  const shell = spawn(join(realpathSync(app), 'Contents/MacOS/job-applier'), [], {
    env: {
      PATH: '/usr/bin:/bin',
      HOME: home,
      CFFIXED_USER_HOME: home,
      TMPDIR: cleanEnv().TMPDIR,
      JOB_APPLIER_PORT: String(port),
      // No real browser may start in this home: it has no keychain, and macOS would ask for one.
      JOB_APPLIER_BROWSER_BIN: join(home, 'no-browser'),
      JOB_APPLIER_TEST_WINDOW: process.env.JOB_APPLIER_TEST_WINDOW ?? '-1700,100',
    },
    stdio: 'ignore',
  })
  const origin = `http://127.0.0.1:${port}`
  const answers = () =>
    fetch(`${origin}/app`, { signal: AbortSignal.timeout(5000) }).then(
      ({ status }) => status === 200,
      () => false,
    )
  const data = join(home, 'Library/Application Support', channels.release.name, 'Data')
  try {
    if (!(await until(answers, 120))) {
      const log = join(data, 'server.log')
      const said = existsSync(log) ? readFileSync(log, 'utf8').slice(-3000) : ''
      throw new Error(`The finished app does not start.\n${said}`)
    }
    const jobs = await fetch(`${origin}/editor/tracker`, {
      method: 'POST',
      headers: { Origin: origin, 'Content-Type': 'application/json' },
      body: '{}',
    }).then(async (answer) => ((await answer.json()) as { jobs?: unknown[] }).jobs)
    if (jobs?.length !== 0 || !existsSync(join(data, 'pikku.db')))
      throw new Error('The finished app did not start with empty data of its own.')
    if (shell.exitCode !== null) throw new Error('The finished app closed by itself.')
  } finally {
    shell.kill('SIGTERM')
    if (!(await until(async () => shell.exitCode !== null || shell.signalCode !== null, 30)))
      shell.kill('SIGKILL')
  }
  if (!(await until(async () => !(await answers()), 30)))
    throw new Error(`The finished app left its server running on port ${port}.`)
}

/** Tests the app in the disk image, and that the update holds the very same one. */
export async function testFinished(options: {
  archive: string
  image: string
  /** A temporary folder. */
  work: string
  notarized: boolean
}) {
  const { archive, image, work, notarized } = options
  const name = `${channels.release.name}.app`
  const [mount, downloaded, updated] = ['mount', 'downloaded', 'updated'].map((folder) => {
    mkdirSync(join(work, folder))
    return join(work, folder)
  }) as [string, string, string]
  run('/usr/bin/hdiutil', ['attach', image, '-nobrowse', '-readonly', '-mountpoint', mount])
  try {
    run('/usr/bin/ditto', [join(mount, name), join(downloaded, name)])
  } finally {
    run('/usr/bin/hdiutil', ['detach', mount, '-force', '-quiet'])
  }
  run('/usr/bin/tar', ['-xzf', archive, '-C', updated])
  run('/usr/bin/diff', ['-r', join(downloaded, name), join(updated, name)])
  const app = join(downloaded, name)
  if (notarized) {
    checkNotarized(image, true)
    checkNotarized(app)
    checkNotarized(join(updated, name))
  }
  const root = resolve(import.meta.dirname, '../..')
  run(
    process.execPath,
    ['test', './scripts/mac-app.test.ts'],
    { ...cleanEnv(), JOB_APPLIER_APP: app, JOB_APPLIER_RELEASE: '1' },
    root,
  )
  await tryApp(app, join(work, 'home'))
}
