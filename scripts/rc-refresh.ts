// bun run rc:refresh [--empty] | --notarized [--empty | --no-install]
//
// Makes the installed release candidate the newest main: it is built and signed on this Mac, and
// Job Applier RC is replaced and opened again. With --notarized, GitHub builds it and Apple checks
// it, as for a release. See docs/mac-release.md.
// It never touches Job Applier itself and never speaks to the update server.
import { spawn, spawnSync } from 'node:child_process'
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
} from 'node:fs'
import { connect } from 'node:net'
import { tmpdir, userInfo } from 'node:os'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { candidateImage, commitFile, run, sourceOf } from './release/build.ts'
import { channels } from './release/channel.ts'
import { buildHere, onlyOne } from './rc-build.ts'
import { checkSignature } from './sign-mac.mjs'

const usage = `bun run rc:refresh [--empty] | --notarized [--empty | --no-install]

Builds the newest main as Job Applier RC on this Mac, signs it, installs it and opens it.
  --empty       start it with no data: removes only the release candidate's own data
  --notarized   the final check before a release: GitHub builds and tests it, and Apple checks it.
                This takes about ten minutes
  --no-install  with --notarized: stop when the disk image is ready
  --home <folder> --port <number>
                a trial of this checkout's commit, whatever branch it is on. The app and its data
                are in that folder, and the real release candidate is left alone`

const root = resolve(import.meta.dirname, '..')
const { name, identifier } = channels.rc
const app = `/Applications/${name}.app`
/** Where one release candidate is: in the person's home folder, or in a trial's own. */
type Place = { home: string; port: number; app: string }
const support = (home: string) => join(home, 'Library/Application Support', name)
/** `CANDIDATE_PORT` in apps/app/src-tauri/src/settings.rs. */
const candidatePort = 7304
/** The live tracker, dev:live and the release candidate. */
const taken = [7104, 7204, 7205, candidatePort]
const say = (text: string) => console.log(`• ${text}`)
const short = (commit: string) => commit.slice(0, 7)

export function options(args: string[]) {
  const { values } = parseArgs({
    args,
    options: {
      empty: { type: 'boolean', default: false },
      'no-install': { type: 'boolean', default: false },
      notarized: { type: 'boolean', default: false },
      home: { type: 'string' },
      port: { type: 'string' },
      help: { type: 'boolean', short: 'h', default: false },
    },
  })
  const { empty, notarized, help, home } = values
  const install = !values['no-install']
  if (empty && !install)
    throw new Error('Use --empty or --no-install, not both: only an installed app is emptied.')
  if (!install && !notarized)
    throw new Error('--no-install needs --notarized: only that makes a disk image.')
  if (home === undefined && values.port === undefined)
    return { empty, install, notarized, help, trial: null }
  const port = Number(values.port)
  if (!home || !isAbsolute(home) || !Number.isInteger(port) || port < 1024 || port > 65535)
    throw new Error('A trial needs --home with a full path, and --port, both.')
  if (notarized) throw new Error('A trial is built here. Leave out --notarized.')
  if (taken.includes(port)) throw new Error(`Port ${port} belongs to another Job Applier.`)
  const trial: Place = { home, port, app: join(home, `${name}.app`) }
  return { empty, install, notarized, help, trial }
}

/** The commit an installed release candidate was built from, or null when it does not say. */
export function installedCommit(place = app) {
  const file = join(place, commitFile)
  const commit = existsSync(file) ? readFileSync(file, 'utf8').trim() : ''
  return /^[0-9a-f]{40}$/.test(commit) ? commit : null
}

/** What there is to do. Throws when this checkout is not on the newest main. */
export function plan(now: {
  head: string
  main: string
  installed: string | null
  empty: boolean
}): 'build' | 'empty' | 'nothing' {
  if (now.head !== now.main)
    throw new Error(
      `This checkout is on ${short(now.head)}, but origin/main is ${short(now.main)}, and only that is built. Push or pull first.`,
    )
  if (now.installed !== now.main) return 'build'
  return now.empty ? 'empty' : 'nothing'
}

/** Gives `folder` back if it is exactly the candidate's own data, with no link on the way there. */
export function checkDataFolder(folder: string, home: string) {
  const own = join(support(home), 'Data')
  if (folder !== own) throw new Error(`Only ${own} is ever emptied, not “${folder}”.`)
  let place = home
  for (const part of ['Library', 'Application Support', name, 'Data']) {
    place = join(place, part)
    if (lstatSync(place, { throwIfNoEntry: false })?.isSymbolicLink())
      throw new Error(`${place} is a link, so the data was not emptied.`)
  }
  return own
}

/** Asks until `done` says yes. False when it never did. */
async function until(done: () => boolean | Promise<boolean>, seconds: number, every = 0.5) {
  const end = Date.now() + seconds * 1000
  while (!(await done())) {
    if (Date.now() > end) return false
    await Bun.sleep(every * 1000)
  }
  return true
}

/** Starts the build and gives its run. GitHub's answer names the run, so no other can be taken for it. */
function startBuild(commit: string) {
  const answer = JSON.parse(
    run('gh', [
      ...['api', '--method', 'POST', '-H', 'X-GitHub-Api-Version: 2026-03-10'],
      'repos/{owner}/{repo}/actions/workflows/build-mac.yml/dispatches',
      ...['-f', 'ref=main', '-F', 'inputs[rc]=true'],
    ]) || '{}',
  ) as { workflow_run_id?: number; html_url?: string }
  if (!answer.workflow_run_id)
    throw new Error('GitHub did not say which run it started. Look for it under Actions.')
  const id = String(answer.workflow_run_id)
  return { id, url: answer.html_url ?? `run ${id}`, commit }
}

async function waitForBuild({ id, url, commit }: ReturnType<typeof startBuild>) {
  let failures = 0
  let ended = ''
  const finished = await until(
    () => {
      let found: { status: string; conclusion: string; headSha: string }
      try {
        found = JSON.parse(run('gh', ['run', 'view', id, '--json', 'status,conclusion,headSha']))
        failures = 0
      } catch (error) {
        // The run is not listed at once, and the network can drop during a long wait.
        if (++failures < 20) return false
        throw new Error(`GitHub does not answer about the build: ${url}`, { cause: error })
      }
      if (found.headSha !== commit) {
        run('gh', ['run', 'cancel', id])
        throw new Error(`main moved on while the build started, so it was cancelled: ${url}`)
      }
      ended = found.conclusion
      return found.status === 'completed'
    },
    3 * 60 * 60,
    20,
  )
  if (!finished) throw new Error(`The build did not finish in three hours: ${url}`)
  if (ended !== 'success') throw new Error(`The build ended with “${ended}”: ${url}`)
}

const answers = (port: number) =>
  new Promise<boolean>((done) => {
    const socket = connect(port, '127.0.0.1')
    const end = (open: boolean) => {
      socket.destroy()
      done(open)
    }
    socket.once('connect', () => end(true))
    socket.once('error', () => end(false))
  })

/** Asking this does not open the app. An app this Mac has never seen is an error, so not running. */
function running() {
  const script = `application id "${identifier}" is running`
  const { stdout } = spawnSync('/usr/bin/osascript', ['-e', script], { encoding: 'utf8' })
  return stdout.trim() === 'true'
}

/** The processes of exactly this program. A chat's plugin runs on the server's, with arguments. */
const processes = (program: string) =>
  run('/bin/ps', ['-axww', '-o', 'pid=,command='])
    .split('\n')
    .map((line) => /^\s*(\d+) (.*)$/.exec(line))
    .filter((found) => found?.[2] === program)
    .map((found) => Number(found![1]))

/** A server that an earlier version of this command started without the app. It keeps the data. */
const leftServer = ({ home }: Place) => join(support(home), 'Server/pikku-server')

/** Ends what runs in `place`: the app, and a server left without one. */
async function quit(place: Place) {
  const trial = place.app !== app
  const own = () => [
    ...processes(leftServer(place)),
    ...(trial ? processes(join(place.app, 'Contents/MacOS/job-applier')) : []),
  ]
  const up = () => (!trial && running()) || own().length > 0
  if (up()) say(`Quitting ${name}`)
  if (!trial && running())
    run('/usr/bin/osascript', ['-e', `tell application id "${identifier}" to quit`])
  for (const pid of own()) process.kill(pid, 'SIGTERM')
  if (!(await until(async () => !up() && !(await answers(place.port)), 60, 0.1)))
    throw new Error(
      up()
        ? `${name} did not quit. Quit it yourself, then try again.`
        : `Another program uses port ${place.port}. Stop it, then try again.`,
    )
  rmSync(join(support(place.home), 'Server'), { recursive: true, force: true })
}

function checkNotarized(place: string) {
  const result = spawnSync('/usr/sbin/spctl', ['-a', '-vv', place], { encoding: 'utf8' })
  // It answers on the error output, also when all is well.
  if (result.status !== 0 || !result.stderr.includes('source=Notarized Developer ID'))
    throw new Error(`macOS does not see ${place} as notarized.\n${result.stderr}`)
}

/** For an app that never leaves this Mac: whole, and signed by our team. */
function checkSigned(place: string) {
  run('/usr/bin/codesign', ['--verify', '--deep', '--strict', place])
  checkSignature(place)
}

/** The old app stays until the new one is copied whole and checked. */
async function install(from: string, commit: string, place: Place, check: typeof checkSigned) {
  say(`Installing ${name}`)
  const next = join(dirname(place.app), `.${name}.next.app`)
  mkdirSync(dirname(place.app), { recursive: true })
  try {
    rmSync(next, { recursive: true, force: true })
    run('/usr/bin/ditto', [from, next])
    if (installedCommit(next) !== commit) throw new Error('The new app is from another commit.')
    check(next)
    await quit(place)
    rmSync(place.app, { recursive: true, force: true })
    renameSync(next, place.app)
    check(place.app)
  } finally {
    rmSync(next, { recursive: true, force: true })
  }
}

async function installImage(image: string, commit: string, place: Place) {
  const mount = mkdtempSync(join(tmpdir(), 'job-applier-rc-'))
  try {
    run('/usr/bin/hdiutil', [...['attach', image, '-nobrowse', '-readonly', '-mountpoint', mount]])
    try {
      await install(join(mount, `${name}.app`), commit, place, checkNotarized)
    } finally {
      run('/usr/bin/hdiutil', ['detach', mount, '-force', '-quiet'])
    }
  } finally {
    // Not recursive: if the image is still attached, nothing in it is touched.
    spawnSync('/bin/rmdir', [mount])
  }
}

function emptyData(place: Place) {
  const folder = checkDataFolder(join(support(place.home), 'Data'), place.home)
  say(`Removing ${folder}`)
  rmSync(folder, { recursive: true, force: true })
}

async function reopen(place: Place) {
  say(`Opening ${name}`)
  // A setting in this shell must not reach the app: it would look for its data there.
  const env = { PATH: '/usr/bin:/bin', HOME: place.home }
  if (place.app === app) {
    const opened = spawnSync('/usr/bin/open', ['-g', app], { env, encoding: 'utf8' })
    if (opened.status !== 0) throw new Error(`${name} did not open.\n${opened.stderr}`)
  } else {
    // A setting in its environment makes it an app of its own. See settings.rs and window.rs.
    const own = {
      CFFIXED_USER_HOME: place.home,
      TMPDIR: tmpdir(),
      JOB_APPLIER_PORT: String(place.port),
      JOB_APPLIER_TEST_WINDOW: process.env.JOB_APPLIER_TEST_WINDOW ?? '-1700,100',
    }
    const program = join(place.app, 'Contents/MacOS/job-applier')
    spawn(program, [], { env: { ...env, ...own }, detached: true, stdio: 'ignore' }).unref()
  }
  const address = `http://127.0.0.1:${place.port}/app`
  const answered = () =>
    fetch(address, { signal: AbortSignal.timeout(5000) }).then(
      ({ status }) => status === 200,
      () => false,
    )
  if (!(await until(answered, 120, 0.2)))
    throw new Error(`${name} does not answer at ${address}. See its server-rc.log.`)
  say(`${name} is ready at ${address}, after ${Math.round(performance.now() / 1000)} seconds`)
}

/** GitHub builds it and release-mac.ts signs it. Gives the disk image. */
async function buildNotarized(commit: string) {
  const { version } = sourceOf(commit)
  const build = startBuild(commit)
  say(`Waiting for GitHub: ${build.url}`)
  await waitForBuild(build)
  const signed = spawnSync(process.execPath, ['scripts/release-mac.ts', build.id, '--rc'], {
    stdio: 'inherit',
  })
  if (signed.status !== 0)
    throw new Error(`Signing failed. To repeat only that: bun run release:mac ${build.id} --rc`)
  const image = join(root, candidateImage(version, commit))
  if (!existsSync(image)) throw new Error(`There is no disk image at ${image}.`)
  return image
}

/** The installed commit, or null when that copy is not notarized and has to be. */
function current(notarized: boolean) {
  const commit = installedCommit()
  if (commit && notarized)
    try {
      checkNotarized(app)
    } catch {
      return null
    }
  return commit
}

async function main() {
  const { empty, install: wanted, notarized, help, trial } = options(process.argv.slice(2))
  if (help) return console.log(usage)
  if (process.platform !== 'darwin') throw new Error('The release candidate is a Mac app.')
  process.chdir(root)
  onlyOne(() => say('Another refresh is running on this Mac. Waiting for it to end'))
  const place = trial ?? { home: userInfo().homedir, port: candidatePort, app }
  if (empty) checkDataFolder(join(support(place.home), 'Data'), place.home)
  const head = run('git', ['rev-parse', 'HEAD'])
  let commit = head
  if (!trial) {
    run('git', ['fetch', '--quiet', 'origin', '+refs/heads/main:refs/remotes/origin/main'])
    commit = run('git', ['rev-parse', 'origin/main'])
    const todo = plan({ head, main: commit, installed: current(notarized), empty })
    if (todo !== 'build') {
      say(`${name} is already built from ${short(commit)}, the newest main`)
      // The app cannot open while a server without a window has its data.
      if (todo === 'nothing' && !processes(leftServer(place)).length) return
      await quit(place)
      if (empty) emptyData(place)
      return reopen(place)
    }
  }
  const changes = run('git', ['status', '--porcelain'])
  if (changes)
    throw new Error(`Only commits are built, and this checkout has other changes:\n${changes}`)

  say(`Building ${run('git', ['log', '-1', '--format=%h %s', commit])}`)
  if (notarized) {
    const image = await buildNotarized(commit)
    if (!wanted) return
    await installImage(image, commit, place)
  } else {
    await install(await buildHere(commit), commit, place, checkSigned)
  }
  if (empty) emptyData(place)
  await reopen(place)
}

if (import.meta.main)
  await main().catch((error: Error) => {
    console.error(error.message)
    process.exitCode = 1
  })
