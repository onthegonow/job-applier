// The checks before a push, as one command: `bun run verify`. See AGENTS.md.
//
// It works out what changed against origin/main, runs the generate, build, type, lint and format
// steps that change can break, and then only the test files the change affects. Pikku calls
// functions and workflow steps by name, so a test is affected not only when it imports a changed
// file but also when it names, as a string, something a changed backend file exports or registers.
// A test that loads the app through its generated entry is followed further: from each route, function
// and schedule named on the way to the file behind it, and on through that file's imports.
//
// Run it directly, never inside the `heavy` lock: it takes the lock for each command itself.
// Before each of those it also waits for a release that is being made on this Mac.
//   --base <ref>   compare with this instead of origin/main
//   --list         print the steps and the chosen test files with the reason for each, run nothing
//   --head <ref>   with --list: judge that commit instead of the working folder
//   --strict       fail when the change needs the full suite, which only GitHub runs
//   --all          run the whole unit suite (for CI, never locally)
//   --budget <f> <seconds>  only judge the test times that Bun wrote to this file, and how long the
//                  whole run took (for CI, see test-budget.ts)
//   --scenario-budget <f>  only judge the last scenario run (for CI, see scenario-budget.ts)
import { spawnSync } from 'node:child_process'
import {
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  statSync,
} from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join, posix } from 'node:path'
import { fileURLToPath } from 'node:url'
import { waitForRelease } from './release/lock.ts'
import { withinScenarioBudget } from './scenario-budget.ts'
import { withinBudget } from './test-budget.ts'

/** The files of a checkout, by path from its root. `before` is a file as it was at the base. */
export type Repo = {
  files: string[]
  read: (file: string) => string | undefined
  before?: (file: string) => string | undefined
}
export type Step = {
  name: string
  run: string[]
  cwd?: string
  heavy?: boolean
  skip?: string
  prepare?: () => void
}

const backend = 'packages/functions/src/'
const preload = 'packages/functions/test/lib/fixtures/unit-setup.ts'
export const guards = [
  'scripts/pikku-native.test.ts',
  'scripts/provider-boundary.test.ts',
  // Reads every source file, so a new file can fail it without importing or naming anything.
  'packages/functions/test/lib/preview.test.ts',
]
// The folders and exclusions of `test:unit` in package.json. verify.test.ts keeps the two in step.
export const testRoots = ['packages/functions/test', 'scripts', 'apps/app/test']
const notUnit = /^scripts\/mac-(app|pdf)\.test\.ts$/
const code = /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/
export const isTest = (file: string) =>
  /\.(test|spec)\.(ts|tsx|js|jsx|mjs|cjs)$/.test(file) &&
  testRoots.some((root) => file.startsWith(`${root}/`)) &&
  !notUnit.test(file)
const testSide = (file: string) => testRoots.some((root) => file.startsWith(`${root}/`))

// A change these cannot be traced from: it can reach any test without an import or a name.
const unseen: [RegExp, string][] = [
  [/^bun\.lock$|(^|\/)package\.json$|^patches\//, 'changes the installed packages or scripts'],
  [/(^|\/)(pikku\.config\.json|tsconfig\.json|bunfig\.toml)$/, 'changes how every file is built'],
  [new RegExp(`^${preload}$`), 'is loaded before every test file'],
  [/^db\//, 'is a migration, which every test with a database runs'],
]
// A changed file may send this many test files to run. Past it, only the nearest ones run: as many
// steps away as fit, and always those one step away.
const tooMany = 30

const importPattern =
  /\b(?:import|export)\b[^'"`;()]*?\bfrom\s*['"]([^'"\n]+)['"]|\b(?:import|require)\s*\(?\s*['"]([^'"\n]+)['"]/g
/** Every path a file imports, type-only imports included. */
export const imports = (text: string) =>
  [...text.matchAll(importPattern)].map((match) => match[1] ?? match[2])

const fit = (pattern: string, name: string) => {
  const star = pattern.indexOf('*')
  if (star < 0) return pattern === name ? '' : undefined
  const head = pattern.slice(0, star)
  const tail = pattern.slice(star + 1)
  return name.length >= head.length + tail.length && name.startsWith(head) && name.endsWith(tail)
    ? name.slice(head.length, name.length - tail.length)
    : undefined
}
const fill = (target: string, part: string) => target.replace('*', () => part)
type Target = string | { default?: unknown; import?: unknown } | null
/** What this script reads from a package.json or tsconfig.json. */
type Settings = {
  name?: string
  main?: string
  exports?: string | Record<string, Target>
  imports?: Record<string, Target>
  compilerOptions?: { paths?: Record<string, string[]> }
}
const parse = (text: string | undefined): Settings => {
  try {
    return text ? (Bun.JSONC.parse(text) as Settings) : {}
  } catch {
    return {}
  }
}

/** Resolves an import to a file of the repo: relative paths, tsconfig `paths`, package.json
 * `imports` and the workspace's own packages. Anything else, such as a generated file, is undefined. */
export function resolver(repo: Repo, also: string[] = []) {
  const known = new Set([...repo.files, ...also])
  const endings = ['', '.ts', '.tsx', '.mts', '.js', '.jsx', '.mjs', '.json']
  const settle = (path: string) => {
    const whole = posix.normalize(path)
    const bare = whole.replace(/\.(js|jsx|mjs|cjs)$/, '')
    for (const stem of new Set([whole, bare, `${whole}/index`]))
      for (const ending of endings) if (known.has(stem + ending)) return stem + ending
  }
  const packages = new Map<string, { dir: string; exports: Settings['exports']; main?: string }>()
  for (const file of repo.files) {
    if (!/(^|\/)package\.json$/.test(file) || file.includes('node_modules/')) continue
    const { name, exports, main } = parse(repo.read(file))
    if (name) packages.set(name, { dir: posix.dirname(file), exports, main })
  }
  const found = new Map<string, [string, string[]][]>()
  const aliases = (dir: string): [string, string[]][] => {
    const seen = found.get(dir)
    if (seen) return seen
    const here: [string, string[]][] = []
    const paths = parse(repo.read(posix.join(dir, 'tsconfig.json'))).compilerOptions?.paths ?? {}
    for (const [pattern, targets] of Object.entries(paths))
      here.push([pattern, targets.map((target) => posix.join(dir, target))])
    const own = parse(repo.read(posix.join(dir, 'package.json'))).imports ?? {}
    for (const [pattern, target] of Object.entries(own)) {
      const path = typeof target === 'string' ? target : (target?.default ?? target?.import)
      if (typeof path === 'string') here.push([pattern, [posix.join(dir, path)]])
    }
    const all = dir === '.' ? here : [...here, ...aliases(posix.dirname(dir))]
    found.set(dir, all)
    return all
  }
  return (from: string, name: string): string | undefined => {
    if (name.startsWith('.')) return settle(posix.join(posix.dirname(from), name))
    for (const [pattern, targets] of aliases(posix.dirname(from))) {
      const part = fit(pattern, name)
      if (part === undefined) continue
      for (const target of targets) {
        const file = settle(fill(target, part))
        if (file) return file
      }
    }
    for (const [pkg, { dir, exports, main }] of packages) {
      if (name !== pkg && !name.startsWith(`${pkg}/`)) continue
      const inside = `.${name.slice(pkg.length)}`
      const table = typeof exports === 'string' ? { '.': exports } : (exports ?? {})
      for (const [pattern, target] of Object.entries(table)) {
        const part = fit(pattern, inside)
        const path = typeof target === 'string' ? target : (target?.default ?? target?.import)
        if (part !== undefined && typeof path === 'string')
          return settle(posix.join(dir, fill(path, part)))
      }
      return settle(posix.join(dir, inside === '.' ? (main ?? 'index') : inside))
    }
  }
}

const text = /\s*(?:'([^'\n]*)'|"([^"\n]*)"|`([^`]*)`)\s*(,?)/y
/** What Pikku knows a backend file by: the functions and workflows it exports, the steps its
 * workflows name, and the names its wirings register. `starts` are step names that end in a value. */
export function names(source: string) {
  const exact = new Set<string>()
  const starts = new Set<string>()
  const add = (name: string) => {
    const fixed = name.split('${')[0]
    if (fixed !== name && fixed.trim().length >= 6) starts.add(fixed)
    else if (fixed === name && name.length >= 4) exact.add(name)
  }
  for (const match of source.matchAll(/\bexport\s+const\s+(\w+)\s*=\s*pikku\w*\(/g)) add(match[1])
  for (const match of source.matchAll(/\bworkflow\.(do|waitFor|sleep|approval)\(/g)) {
    let at = match.index + match[0].length
    // The step's own name, then for `do` the function it calls.
    for (let left = match[1] === 'do' ? 2 : 1; left > 0; left--) {
      text.lastIndex = at
      const found = text.exec(source)
      if (!found) break
      add(found[1] ?? found[2] ?? found[3])
      at = text.lastIndex
      if (!found[4]) break
    }
  }
  const registers = [
    ...(/\bworkflow\.waitFor\(/.test(source) ? ['check'] : []),
    ...(/\bwire[A-Z]\w*\(/.test(source) ? ['name'] : []),
  ]
  if (registers.length)
    for (const match of source.matchAll(
      new RegExp(`\\b(?:${registers.join('|')})\\s*:\\s*(['"])([^'"\\n]+)\\1`, 'g'),
    ))
      add(match[2])
  return { exact, starts }
}

// The generated entry that registers the whole app. Git does not have it, so imports end there.
const entry = /(^|\/)pikku-bootstrap\.gen(\.\w+)?$/
// What the entry runs for every request, whatever is asked: it has no name to call it by.
const everywhere = /\badd(?:Global|HTTP)(?:Middleware|Permission)\(|\bwireAddon\(/

/** Where each name the generated entry registers is defined: functions, workflows, schedules and
 * routes. A name ending in `/` stands for every route below it, as in `'/tasks/' + action`. */
export function registered(repo: Repo) {
  const at = new Map<string, Set<string>>()
  const always: string[] = []
  const add = (name: string, file: string) => at.set(name, (at.get(name) ?? new Set()).add(file))
  for (const file of repo.files) {
    if (!file.startsWith(backend) || !code.test(file)) continue
    const source = repo.read(file) ?? ''
    if (everywhere.test(source)) always.push(file)
    for (const [, name] of source.matchAll(/\bexport\s+const\s+(\w+)\s*=\s*pikku\w*\(/g))
      add(name, file)
    if (!/\bwire[A-Z]\w*\(/.test(source)) continue
    for (const [, name] of source.matchAll(/\bname\s*:\s*['"]([^'"\n]+)['"]/g)) add(name, file)
    for (const [, route] of source.matchAll(/\broute\s*:\s*['"](\/[^'"\n]*)['"]/g)) {
      add(route, file)
      for (let end = route.indexOf('/', 1); end > 0; end = route.indexOf('/', end + 1))
        add(route.slice(0, end + 1), file)
    }
  }
  return { at, always }
}

const escaped = (name: string) => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** The unit test files a change affects, each with its reason, and the changed files whose
 * reach cannot be traced. The two guards are always chosen. */
export function affectedTests(repo: Repo, changed: string[]) {
  const resolve = resolver(repo, changed)
  const changes = new Set(changed)
  const tests = repo.files.filter(isTest)
  const blind = new Map<string, string>()
  for (const file of changed) {
    const why = unseen.find(([pattern]) => pattern.test(file))?.[1]
    if (why) blind.set(file, why)
  }

  // Names the changed backend files are called by, now or before the change, and whose they are.
  const owner = new Map<string, string>()
  const startOwner = new Map<string, string>()
  for (const file of changed) {
    if (!file.startsWith(backend) || !code.test(file)) continue
    for (const source of [repo.read(file), repo.before?.(file)]) {
      if (!source) continue
      const found = names(source)
      for (const name of found.exact) if (!owner.has(name)) owner.set(name, file)
      for (const name of found.starts) if (!startOwner.has(name)) startOwner.set(name, file)
    }
  }
  const any = (list: Iterable<string>) => [...list].map(escaped).join('|')
  const named = owner.size ? new RegExp(`(['"\`])(${any(owner.keys())})\\1`, 'g') : undefined
  const begun = startOwner.size ? new RegExp(`['"\`](${any(startOwner.keys())})`, 'g') : undefined
  // A changed file that is not code is read, not imported: look for its name instead.
  const read = changed.filter((file) => !code.test(file) && !blind.has(file))

  // For one file: each changed file that touches it directly, and how.
  const touches = new Map<string, Map<string, string>>()
  const touched = (file: string) => {
    const seen = touches.get(file)
    if (seen) return seen
    const how = new Map<string, string>()
    if (changes.has(file)) how.set(file, 'changed')
    const source = testSide(file) ? (repo.read(file) ?? '') : ''
    for (const match of named ? source.matchAll(named) : [])
      if (!how.has(owner.get(match[2])!))
        how.set(owner.get(match[2])!, `names '${match[2]}', which ${owner.get(match[2])} defines`)
    for (const match of begun ? source.matchAll(begun) : [])
      if (!how.has(startOwner.get(match[1])!))
        how.set(
          startOwner.get(match[1])!,
          `names the step '${match[1].trim()}…' of ${startOwner.get(match[1])}`,
        )
    for (const other of read)
      if (source.includes(posix.basename(other)) && !how.has(other))
        how.set(other, `names ${other}`)
    touches.set(file, how)
    return how
  }
  type Links = { imports: string[]; entry: boolean; calls: string[] }
  const app = registered(repo)
  const links = new Map<string, Links>()
  const linked = (file: string) => {
    let found = links.get(file)
    if (!found) {
      const source = code.test(file) ? (repo.read(file) ?? '') : ''
      const all = imports(source)
      const to = all.map((name) => resolve(file, name)).filter((path) => path !== undefined)
      // Backend code names functions for many reasons, such as labels. Only a workflow's count.
      const callsByName = !file.startsWith(backend) || /\bworkflow\.(do|waitFor)\(/.test(source)
      const literals = callsByName ? [...source.matchAll(/['"`](\/?\w[\w/-]*)/g)] : []
      const calls = literals.flatMap(([, name]) => [...(app.at.get(name) ?? [])])
      found = {
        imports: [...new Set(to)],
        entry: all.some((name) => entry.test(name)),
        calls: [...new Set(calls)],
      }
      links.set(file, found)
    }
    return found
  }

  // For each test: the changed files that reach it, each with the first reason found and how many
  // files away it is. A test that changed or names the change itself is 0 away, one that imports
  // the changed file directly is 1 away.
  const reached = new Map<string, Map<string, { why: string; far: number }>>()
  for (const test of tests) {
    const causes = new Map<string, { why: string; far: number }>()
    const depth = new Map([[test, 0]])
    const queue = [test]
    let running = false
    const visit = (files: string[], far: number) => {
      for (const next of files)
        if (!depth.has(next)) {
          depth.set(next, far)
          queue.push(next)
        }
    }
    for (let at = 0; at < queue.length; at++) {
      const file = queue[at]
      const far = depth.get(file)!
      for (const [cause, how] of touched(file)) {
        if (causes.has(cause) || blind.has(cause)) continue
        const through = how === 'changed' ? `imports ${file}` : `imports ${file}, which ${how}`
        // A helper that only names the change is itself one more step on the way to it.
        const steps = how === 'changed' || far === 0 ? far : far + 1
        causes.set(cause, { why: file === test ? how : through, far: steps })
      }
      const { imports: next, entry: starts, calls } = linked(file)
      visit(next, far + 1)
      if (running) visit(calls, far + 1)
      // From here on the whole app is loaded, so what was named before this file counts too.
      else if (starts) {
        running = true
        visit(app.always, far + 1)
        for (const seen of queue.slice(0, at + 1)) visit(linked(seen).calls, far + 1)
      }
    }
    reached.set(test, causes)
  }
  // A file most tests load is a fixture, not a reason to run them all: only the nearest run.
  const within = new Map<string, number>()
  for (const file of changed) {
    if (blind.has(file) || isTest(file)) continue
    const steps = tests.flatMap((test) => reached.get(test)!.get(file)?.far ?? [])
    if (steps.length <= tooMany) continue
    const upTo = (far: number) => steps.filter((step) => step <= far).length
    let far = 1
    while (upTo(far + 1) <= tooMany) far++
    within.set(file, far)
    blind.set(
      file,
      `reaches ${steps.length} of ${tests.length} test files: only the ${upTo(far)} nearest run here`,
    )
  }

  const chosen = new Map<string, string>()
  for (const guard of guards) if (repo.files.includes(guard)) chosen.set(guard, 'always runs')
  for (const test of tests) {
    const cause = [...reached.get(test)!].find(
      ([file, { far }]) => far <= (within.get(file) ?? Infinity),
    )
    if (cause && !chosen.has(test)) chosen.set(test, cause[1].why)
  }
  return { tests: chosen, blind }
}

/** Relative imports that land in a folder git ignores. Such a folder is generated, so it is not
 * there on a clean checkout: reach it through its alias (`#pikku/...`), which the build fills in. */
export function generatedImports(repo: Repo, ignored: (folders: string[]) => string[]) {
  const found: { file: string; name: string; folder: string }[] = []
  for (const file of repo.files) {
    if (!code.test(file)) continue
    for (const name of imports(repo.read(file) ?? ''))
      if (name.startsWith('.'))
        found.push({ file, name, folder: posix.dirname(posix.join(posix.dirname(file), name)) })
  }
  const generated = new Set(ignored([...new Set(found.map((one) => one.folder))]))
  return found
    .filter((one) => generated.has(one.folder))
    .map((one) => `${one.file} imports ${one.name}`)
}

/** The steps for a change, in order. A step the change cannot affect carries the reason in `skip`.
 * `staleTypes` is a checkout whose generated database types are older than its migrations. */
export function plan(
  changed: string[],
  tests: string[],
  { all = false, staleTypes = false } = {},
): Step[] {
  const any = (pattern: RegExp) => changed.some((file) => pattern.test(file))
  const shared =
    /^(package\.json|bun\.lock|bunfig\.toml|tsconfig\.json|pikku\.config\.json|patches\/)/
  const app = any(/^apps\/app\/(?!src-tauri\/)/)
  const packages = any(/^packages\//)
  const database = any(/^db\//)
  const settings = any(shared)
  const built = app || packages || database || settings
  const rust = changed.filter((file) => file.startsWith('apps/app/src-tauri/'))
  const updates = any(
    /^apps\/updates\/|^release\/(layout|version)\.ts$|^scripts\/release\/bucket\.ts$/,
  )
  const unless = (needed: boolean, why: string) => (needed ? undefined : why)
  const nothing = 'nothing it builds or checks changed'
  // Only the changed modules' tests, unless something every module depends on changed.
  const modules = rust.map((file) => /\/src-tauri\/src\/(\w+)(\.rs|\/)/.exec(file)?.[1])
  const filters = modules.every((name) => name && name !== 'lib' && name !== 'main')
    ? [...new Set(modules as string[])]
    : []
  const paths = tests.map((file) => `./${file}`)
  const onlyGuards = tests.every((file) => guards.includes(file))
  const pikku = ['bunx', '--bun', 'pikku']
  return [
    {
      name: 'pikku db codegen',
      run: [...pikku, 'db', 'codegen'],
      heavy: true,
      skip: unless(database || staleTypes, 'no migration changed'),
    },
    // The build's `prebuild` script runs `pikku all` first, so that is no step of its own: it
    // would only do the same half minute of generating twice inside the lock.
    { name: 'build', run: ['bun', 'run', 'build'], heavy: true, skip: unless(built, nothing) },
    {
      name: 'tsc',
      run: ['bunx', 'tsc', '--noEmit'],
      heavy: true,
      skip: unless(packages || database || settings, 'no backend file changed'),
    },
    {
      name: 'apps/app tsc',
      run: ['bun', 'run', '--cwd', 'apps/app', 'tsc'],
      heavy: true,
      skip: unless(built, nothing),
    },
    {
      name: 'lint',
      run: ['bun', 'run', 'lint'],
      heavy: true,
      skip: unless(built || any(/^apps\/updates\//), 'nothing under apps or packages changed'),
    },
    {
      name: 'apps/app lint',
      run: ['bun', 'run', '--cwd', 'apps/app', 'lint'],
      heavy: true,
      skip: unless(app || packages || settings, 'nothing the app uses changed'),
    },
    {
      name: 'format',
      run: ['bun', 'run', 'format:check'],
      skip: unless(any(/^(apps|packages)\//) || settings, 'nothing under apps or packages changed'),
    },
    {
      name: 'cargo test',
      run: ['cargo', 'test', '--locked', '--lib', ...(filters.length ? ['--', ...filters] : [])],
      cwd: 'apps/app/src-tauri',
      heavy: true,
      skip: unless(rust.length > 0, 'apps/app/src-tauri did not change'),
      // Tauri's build wants the server binary to exist. An empty one will do, as in CI.
      prepare: () => {
        const host = /^host: (.+)$/m.exec(spawnSync('rustc', ['-vV'], { encoding: 'utf8' }).stdout)
        mkdirSync('apps/app/src-tauri/binaries', { recursive: true })
        const binary = `apps/app/src-tauri/binaries/pikku-server-${host?.[1]}`
        if (!existsSync(binary)) closeSync(openSync(binary, 'a'))
      },
    },
    ...[
      { name: 'apps/updates types', run: [...pikku, 'all', '--tsc-summary'] },
      { name: 'apps/updates tests', run: ['bun', 'run', 'test:updates'] },
    ].map((step) => ({
      ...step,
      cwd: 'apps/updates',
      heavy: true,
      skip: unless(updates, 'neither apps/updates nor the release files it reads changed'),
    })),
    all
      ? { name: 'tests (whole suite)', run: ['bun', 'run', 'test:unit'], heavy: true }
      : {
          name: `tests (${tests.length} ${tests.length === 1 ? 'file' : 'files'})`,
          run: [
            'bun',
            '--no-env-file',
            'test',
            '--timeout',
            '60000',
            // Each worker loads the app once, as in CI, and no more workers than leave room for the
            // other checkouts on this Mac.
            ...(tests.length > 8 ? ['--parallel=4', '--no-isolate'] : []),
            '--preload',
            `./${preload}`,
            ...paths,
          ],
          heavy: !onlyGuards,
        },
  ]
}

// Everything below runs commands. Nothing above does.

const git = (cwd: string, ...args: string[]) => {
  const done = spawnSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 1 << 28 })
  if (done.status !== 0) throw new Error(`git ${args.join(' ')}: ${done.stderr.trim()}`)
  return done.stdout
}
const list = (output: string) => output.split('\0').filter(Boolean)

function main(argv: string[]) {
  const flags = new Set<string>()
  const values: Record<string, string> = {}
  for (let at = 0; at < argv.length; at++) {
    if (['--base', '--head'].includes(argv[at]) && argv[at + 1]) values[argv[at]] = argv[++at]
    else if (['--list', '--strict', '--all'].includes(argv[at])) flags.add(argv[at])
    else {
      const usage = 'bun run verify [--base <ref>] [--list [--head <ref>]] [--strict] [--all]'
      console.error(argv[at] === '--help' ? usage : `Unknown option ${argv[at]}\n${usage}`)
      return argv[at] === '--help' ? 0 : 2
    }
  }
  const root = fileURLToPath(new URL('..', import.meta.url))
  process.chdir(root)
  const head = values['--head']
  if (head && !flags.has('--list')) {
    console.error('--head only works with --list: the commands run on the working folder.')
    return 2
  }
  const base = git(root, 'merge-base', values['--base'] ?? 'origin/main', head ?? 'HEAD').trim()

  // The files to judge: the working folder, or a copy of the commit --head names.
  let folder = root
  let files: string[]
  let changed: string[]
  if (head) {
    folder = mkdtempSync(join(tmpdir(), 'verify-'))
    process.on('exit', () => rmSync(folder, { recursive: true, force: true }))
    const copied = spawnSync('sh', ['-c', 'git archive "$1" | tar -x -C "$2"', 'sh', head, folder])
    if (copied.status !== 0) throw new Error(`Could not read ${head}: ${copied.stderr}`)
    files = list(git(root, 'ls-tree', '-r', '-z', '--name-only', head))
    changed = list(git(root, 'diff', '--name-only', '-z', base, head))
  } else {
    files = list(git(root, 'ls-files', '-z', '-co', '--exclude-standard'))
    const untracked = list(git(root, 'ls-files', '-z', '-o', '--exclude-standard'))
    changed = [...new Set([...list(git(root, 'diff', '--name-only', '-z', base)), ...untracked])]
  }
  const texts = new Map<string, string | undefined>()
  const repo: Repo = {
    files: files.filter((file) => existsSync(join(folder, file))),
    read: (file) => {
      if (!texts.has(file)) {
        const path = join(folder, file)
        texts.set(file, existsSync(path) ? readFileSync(path, 'utf8') : undefined)
      }
      return texts.get(file)
    },
    before: (file) => {
      const old = spawnSync('git', ['show', `${base}:${file}`], { cwd: root, encoding: 'utf8' })
      return old.status === 0 ? old.stdout : undefined
    },
  }

  const { tests, blind } = affectedTests(repo, changed)
  // A merge can bring a migration this change never touched. The generated types then lag behind.
  const age = (file: string) => (existsSync(file) ? statSync(file).mtimeMs : 0)
  const migrations = files.filter((file) => file.startsWith('db/sqlite/')).map(age)
  const staleTypes =
    !head && age('packages/functions/.pikku/db/schema.gen.ts') < Math.max(0, ...migrations)
  const steps = plan(changed, [...tests.keys()], { all: flags.has('--all'), staleTypes })
  const against = `${values['--base'] ?? 'origin/main'} (${base.slice(0, 7)})`
  console.log(`${changed.length} changed files against ${against}`)
  const fullSuite = () => {
    if (!blind.size || flags.has('--all')) return
    console.log('\nThe full suite is needed, and GitHub runs it on push. It is not run here:')
    for (const [file, why] of blind) console.log(`  ${file} ${why}`)
  }

  if (flags.has('--list')) {
    for (const step of steps)
      console.log(
        `  ${step.skip ? 'skip' : 'run '}  ${step.name}${step.skip ? `: ${step.skip}` : ''}`,
      )
    console.log('\nTest files:')
    for (const [file, why] of tests) console.log(`  ./${file}\n      ${why}`)
    fullSuite()
    return blind.size && flags.has('--strict') ? 1 : 0
  }

  // The folders a shell may name are real ones. No check may read or change them.
  const env = { ...process.env }
  delete env.JOB_APPLIER_ROOT
  delete env.PIKKU_DATA_DIR
  const lock = join(homedir(), 'Library/Caches/job-applier-build/heavy')
  const output = join(mkdtempSync(join(tmpdir(), 'verify-')), 'output')
  process.on('exit', () => rmSync(join(output, '..'), { recursive: true, force: true }))
  const started = performance.now()
  const results: string[] = []
  const line = (state: string, name: string, note: string) =>
    `  ${state.padEnd(8)}${name.padEnd(22)}${note}`
  let failed = false
  for (const step of steps) {
    if (failed || step.skip) {
      results.push(line(failed ? 'not run' : 'skipped', step.name, step.skip ?? ''))
      continue
    }
    step.prepare?.()
    if (step.heavy) waitForRelease(console.log)
    const run = step.heavy && existsSync(lock) ? [lock, ...step.run] : step.run
    process.stdout.write(`${step.name}: ${step.run.join(' ')}\n`)
    const at = performance.now()
    const out = openSync(output, 'w')
    const done = spawnSync(run[0], run.slice(1), {
      cwd: step.cwd,
      env,
      stdio: ['ignore', out, out],
    })
    closeSync(out)
    const seconds = `${((performance.now() - at) / 1000).toFixed(1)}s`
    failed = done.status !== 0
    const printed = readFileSync(output, 'utf8')
    // A failure prints everything the command said. A pass prints only a test run's counts.
    if (failed) console.log(`${printed}\n${step.name} failed${done.error ? `: ${done.error}` : ''}`)
    else if (step.name.startsWith('tests'))
      console.log(
        printed
          .split('\n')
          .filter((text) => /^\s*\d+ (pass|fail|skip)|^Ran \d+ tests/.test(text))
          .join('\n'),
      )
    results.push(line(failed ? 'FAIL' : 'pass', step.name, seconds))
  }
  fullSuite()
  console.log(`\n${results.join('\n')}`)
  const total = `${((performance.now() - started) / 1000).toFixed(1)}s`
  const short = blind.size > 0 && !flags.has('--all')
  const rest = short && !failed ? ' The full suite is still needed.' : ''
  console.log(`\n${failed ? 'Failed' : 'Passed'} in ${total}.${rest}`)
  return failed || (short && flags.has('--strict')) ? 1 : 0
}

if (import.meta.main) {
  const args = process.argv.slice(2)
  if (args[0] === '--budget')
    process.exit(
      withinBudget(JSON.parse(readFileSync(args[1], 'utf8')).files, Number(args[2])) ? 0 : 1,
    )
  if (args[0] === '--scenario-budget')
    process.exit((await withinScenarioBudget(JSON.parse(readFileSync(args[1], 'utf8')))) ? 0 : 1)
  process.exit(main(args))
}
