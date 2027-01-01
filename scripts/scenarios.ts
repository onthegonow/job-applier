// `bun run scenarios`: Pikku's own scenario runner, against a server that skips the code generation
// which `pikku scenario run --spawn` repeats at every start (pikkujs/pikku#3000).
//   --data <filled|empty>  only the scenarios on that data; else both, or what `--flows` needs
//   --generate             only generate, for the CI job that shares the result with the others
//   --no-generate          stop when what Pikku generated does not belong to this code (CI)
//   anything else          goes to `pikku scenario run`
// `pikku dev --serve-only` calls itself internal, and Pikku only warns about a flag it does not
// know. So that warning fails the run here. `bun run scenarios:spawn` is the public way, by hand.
import { spawn, type ChildProcess } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  appendFileSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { waitForRelease } from './release/lock.ts'

const root = fileURLToPath(new URL('..', import.meta.url))
const scratch = join(root, '.pikku-runtime/scenarios')
/** What Pikku read from the code. The server and the runner start from it. */
const state = join(scratch, 'state.json')
/** Which code and which generated files belong together. Written last. */
const stamp = join(scratch, 'stamp.json')
const fixtures = './packages/functions/test/lib/fixtures/flows'
const datasets = ['filled', 'empty']
const readyWithinMs = 60_000

const children = new Set<ChildProcess>()
const fail = (message: string): never => {
  console.error(`\nScenarios not passed: ${message}`)
  process.exit(1)
}

type Options = {
  env?: NodeJS.ProcessEnv
  /** Its output goes only to `see`, not to the screen. */
  quiet?: boolean
  see?: (text: string) => void
  detached?: boolean
}
/** Starts Bun with these arguments. It has ended once all it printed was read. */
function start(args: string[], { env = process.env, quiet, see, detached }: Options = {}) {
  const child = spawn(process.execPath, ['--no-env-file', ...args], {
    cwd: root,
    env,
    // The server's host closes when its input does, so a server never outlives this process.
    stdio: ['pipe', quiet ? 'pipe' : 'inherit', see ? 'pipe' : 'inherit'],
    detached,
  })
  children.add(child)
  for (const stream of [child.stdout, child.stderr])
    stream?.on('data', (chunk: Buffer) => {
      see?.(chunk.toString())
      if (!quiet) process.stderr.write(chunk)
    })
  const ended = new Promise<number>((done) => {
    child.once('error', (error) => fail(error.message))
    child.once('close', (code) => {
      children.delete(child)
      done(code ?? 1)
    })
  })
  return { child, ended }
}
const pikku = (...args: string[]) => ['--bun', 'node_modules/.bin/pikku', ...args]

/** Pikku ignores a flag it does not know, and would then do something else than what was asked. */
function knowsEveryFlag(output: string) {
  const [warning] = /Unknown option: .*/.exec(output) ?? []
  if (warning)
    fail(
      `Pikku no longer has a flag that scripts/scenarios.ts needs. It said “${warning}” See pikkujs/pikku#3000. Until this is fixed, use \`bun run scenarios:spawn\`.`,
    )
}

const list = (...args: string[]) => {
  const { stdout, success } = Bun.spawnSync(['git', 'ls-files', '-z', ...args], { cwd: root })
  if (!success) fail('git could not list the files of this checkout.')
  return stdout.toString().split('\0').filter(Boolean)
}
/** From names and contents, not times: an artifact in CI and a changed branch have other times. */
function fingerprint(files: string[], ...also: string[]) {
  const hash = createHash('sha256').update(also.join('\0'))
  for (const file of [...new Set(files)].sort()) {
    const path = join(root, file)
    const found = lstatSync(path, { throwIfNoEntry: false })
    const text = found?.isSymbolicLink()
      ? readlinkSync(path)
      : found?.isFile()
        ? readFileSync(path)
        : undefined
    hash.update(`\0${file}\0${text?.length ?? 'none'}\0`).update(text ?? '')
  }
  return hash.digest('hex')
}
/** All that git tracks or would track, and the Pikku that is installed, whatever the lockfile says. */
const code = () =>
  fingerprint(
    [
      ...list('-co', '--exclude-standard'),
      ...new Bun.Glob('node_modules/@pikku/*/package.json').scanSync({ cwd: root }),
    ],
    root,
    Bun.version,
  )
/** What Pikku wrote. It is another after `pikku all` ran on other code, or when part of it is gone. */
const generated = () =>
  fingerprint([
    ...list('-oi', '--exclude-standard').filter(
      (file) =>
        !/(^|\/)(node_modules|scenario-runs)\//.test(file) &&
        /(^|\/)\.pikku\/|\.gen\.|^packages\/emails\/(dist|src\/paraglide)\//.test(file),
    ),
    '.pikku-runtime/scenarios/state.json',
  ])
const upToDate = () => {
  try {
    const { from, made } = JSON.parse(readFileSync(stamp, 'utf8')) as Record<string, string>
    return from === code() && made === generated()
  } catch {
    return false
  }
}
/** After any change, even inside a function: which edits do not need it, only Pikku could say. */
async function generate() {
  console.log('Generating, because the code or what Pikku made from it changed…')
  mkdirSync(scratch, { recursive: true })
  // Until this is done, nothing vouches for what is there.
  for (const file of [stamp, state]) rmSync(file, { force: true })
  const from = code()
  let output = ''
  const failed = await start(pikku('all', '--state-output', state), {
    // Settings of a real app or of another run do not belong in generated code.
    env: Object.fromEntries(
      Object.entries(process.env).filter(([name]) => !/^(PIKKU|JOB_APPLIER)_/.test(name)),
    ),
    quiet: true,
    see: (text) => (output += text),
  }).ended
  if (failed) fail(`\`pikku all\` failed (${failed}).\n${output}`)
  knowsEveryFlag(output)
  // Pikku only logs that it could not write this file.
  if (!lstatSync(state, { throwIfNoEntry: false }))
    fail(`\`pikku all --state-output\` did not write ${state}.\n${output}`)
  if (code() !== from) fail('the code changed while Pikku generated. Run this again.')
  writeFileSync(stamp, JSON.stringify({ from, made: generated() }))
}

/** The data each scenario runs on is its tag. */
function dataFor(flows: string[]) {
  const { workflows } = JSON.parse(readFileSync(state, 'utf8')) as {
    workflows: { meta: Record<string, { tags?: string[] }> }
  }
  return Map.groupBy(
    flows,
    (name) =>
      datasets.find((data) => workflows.meta[name]?.tags?.includes(data)) ??
      fail(`there is no scenario ${name} with the tag “filled” or “empty”.`),
  )
}

/** One run on one kind of data, in a process that made-up-data.ts was loaded into. */
async function serveAndRun(data: string, rest: string[]) {
  // Before the made-up data is removed, so that nothing writes there afterwards.
  process.prependOnceListener('exit', () => {
    for (const child of children) child.kill('SIGKILL')
  })
  // One the system picks, which is never the port of a real app.
  const probe = Bun.listen({ hostname: '127.0.0.1', port: 0, socket: { data() {} } })
  const { port } = probe
  probe.stop(true)
  const url = `http://127.0.0.1:${port}`
  let output = ''
  const ready = Promise.withResolvers<void>()
  const server = start(
    pikku(
      ...['dev', '--backend', 'api', '--serve-only', '--state-input', state, '--port', `${port}`],
      ...['--no-watch', '--no-hmr', '--no-frontends', '--test'],
      ...['--platform-services', `${fixtures}/host.ts`],
    ),
    {
      env: { ...process.env, API_URL: url },
      quiet: true,
      // A group of its own, which made-up-data.ts ends together with all that the server started.
      detached: true,
      see: (text) => {
        output += text
        knowsEveryFlag(output)
        if (output.includes('• pikku all'))
          fail(
            '`pikku dev --serve-only` generated code, which it must not. See pikkujs/pikku#3000.',
          )
        if (output.includes('pikku: ready')) ready.resolve()
      },
    },
  )
  appendFileSync(process.env.PIKKU_SERVER_PID_FILE!, `${server.child.pid}\n`)
  void server.ended.then((ended) =>
    fail(`the server ended (${ended}) before the scenarios did.\n${output}`),
  )
  // pikku-allow-timer: Bound a server that never starts. Developer command, never deployed.
  const late = setTimeout(
    () => fail(`the server was not ready after ${readyWithinMs / 1000} seconds.\n${output}`),
    readyWithinMs,
  )
  await ready.promise
  clearTimeout(late)
  let warnings = ''
  const failed = await start(
    pikku(
      ...['scenario', 'run', 'flows', '--api-url', url, '--state-input', state],
      ...['--tags', data, ...rest],
    ),
    { see: (text) => (warnings += text) },
  ).ended
  knowsEveryFlag(warnings)
  if (failed) fail(`see above. The server said:\n${output}`)
  process.exit(0)
}

async function main(args: string[]) {
  /** Takes `--name value` or `--name=value` out of the arguments. */
  const take = (...names: string[]) => {
    const at = args.findIndex((arg) => names.includes(arg.split('=')[0]))
    if (at < 0) return undefined
    const [found] = args.splice(at, 1)
    return found.includes('=') ? found.slice(found.indexOf('=') + 1) : args.splice(at, 1)[0]
  }
  const has = (name: string) => args.includes(name) && args.splice(args.indexOf(name), 1).length > 0
  const [only, never] = [has('--generate'), has('--no-generate')]
  const data = take('--data')
  const flows = take('--flows', '-f')
  if (data && !datasets.includes(data)) fail(`--data is “filled” or “empty”, not “${data}”.`)
  waitForRelease(console.log)
  const check = async () => {
    if (upToDate()) return
    if (never) fail('what Pikku generated does not belong to this code (--no-generate).')
    await generate()
  }
  await check()
  if (only) return
  const runs =
    flows && !data ? [...dataFor(flows.split(','))] : [[data, flows?.split(',')] as const]
  for (const [one, names] of runs)
    for (const kind of one ? [one] : datasets) {
      // The code may have changed during the run before this one.
      await check()
      const run = start(
        [
          ...['--preload', join(root, fixtures, 'made-up-data.ts'), 'scripts/scenarios.ts'],
          ...['--serve', kind, ...(names ? ['--flows', names.join(',')] : []), ...args],
        ],
        { env: { ...process.env, SCENARIO_DATA: kind } },
      )
      const failed = await run.ended
      if (failed) process.exit(failed)
      // Otherwise a pass could be of code that is not there any more.
      if (!upToDate()) fail('the code changed during the run. Run this again.')
    }
}

if (import.meta.main) {
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const)
    process.once(signal, () => {
      for (const child of children) child.kill(signal)
      process.exit(1)
    })
  const [first, data, ...rest] = process.argv.slice(2)
  if (first === '--serve') await serveAndRun(data, rest)
  else await main(process.argv.slice(2))
}
