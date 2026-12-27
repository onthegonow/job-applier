import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { affectedTests, generatedImports, guards, plan, testRoots, type Repo } from './verify.ts'

// A small checkout, held in memory. Nothing here builds or runs a test.
const files: Record<string, string> = {
  'tsconfig.json': JSON.stringify({
    compilerOptions: { paths: { '#pikku/*': ['./packages/functions/.pikku/*/index.ts'] } },
  }),
  'packages/functions/src/wirings/turn.workflow.ts': `
    import { pikkuWorkflowFunc } from '#pikku/workflow'
    export const dispatchTurn = pikkuWorkflowFunc({
      func: async (_services, data, { workflow }) => {
        await workflow.waitFor('Wait for this job', { check: 'claimTurn', input: data })
        const limit = await workflow.do(
          'Check for a usage limit',
          'checkUsageLimit',
          data,
        )
        await workflow.sleep(\`Wait out the usage limit \${limit.round}\`, limit.wait)
      },
    })`,
  'packages/functions/src/lib/queue.ts': `export const next = () => 1`,
  'packages/functions/src/lib/clock.ts': `export const now = () => 1`,
  'packages/functions/src/lib/manifest.ts': `
    import manifest from '../../.pikku/mcp/mcp.gen.json' with { type: 'json' }
    import { pikkuFunc } from '#pikku/function'
    import { next } from './queue.js'`,
  'packages/functions/test/steps.test.ts': `const every = ['claimTurn', 'checkUsageLimit']`,
  'packages/functions/test/waits.test.ts': `assert.equal(label, 'Wait out the usage limit 2')`,
  'packages/functions/test/old.test.ts': `if (name === "settleOldTurn") return`,
  'packages/functions/test/queue.test.ts': `import { head } from './helper.js'`,
  'packages/functions/test/helper.ts': `export { next as head } from '../src/lib/queue.js'`,
  'packages/functions/test/clock.test.ts': `import { now } from '../src/lib/clock.ts'`,
  // A command that calls the app's routes, and a test that runs the whole app through its
  // generated entry, which is not in the checkout.
  'packages/functions/src/middleware/access.middleware.ts': `export const only = pikkuMiddleware({})`,
  'packages/functions/src/wirings/tasks.http.ts': `
    import { only } from '../middleware/access.middleware.js'
    wireHTTP({ method: 'post', route: '/tasks/list', func: listTasks, middleware: [only] })`,
  'packages/functions/src/wirings/other.http.ts': `wireHTTP({ route: '/other/read', func: read })`,
  'packages/functions/test/server.ts': `import '../.pikku/pikku-bootstrap.gen.js'`,
  'packages/functions/test/other.test.ts': `import './server.js'; await post('/other/read')`,
  'packages/functions/test/unloaded.test.ts': `assert.equal(path, '/tasks/list')`,
  'scripts/lead.ts': `
    import { now } from '../packages/functions/src/lib/clock.js'
    export const lead = (path) => post('/tasks/' + path)`,
  'scripts/lead.test.ts': `
    import { lead } from './lead.js'
    import '../packages/functions/test/server.js'`,
  'scripts/pikku-native.test.ts': '',
  'scripts/provider-boundary.test.ts': '',
  'docs/notes.md': 'checkUsageLimit',
}
const repo: Repo = {
  files: Object.keys(files),
  read: (file) => files[file],
  before: (file) =>
    file.endsWith('turn.workflow.ts') ? `await workflow.do('Settle', 'settleOldTurn', data)` : '',
}
const chosen = (...changed: string[]) => {
  const { tests, blind } = affectedTests(repo, changed)
  return { tests: [...tests.keys()].filter((file) => !guards.includes(file)), why: tests, blind }
}

void test('a test is chosen by its imports and by the names a changed backend file is called by', () => {
  // Today's first break: nothing imports the workflow, the tests only name its steps.
  const named = chosen('packages/functions/src/wirings/turn.workflow.ts')
  // The last one names a step that the change removed.
  assert.deepEqual(named.tests, [
    'packages/functions/test/steps.test.ts',
    'packages/functions/test/waits.test.ts',
    'packages/functions/test/old.test.ts',
  ])
  assert.match(named.why.get('packages/functions/test/steps.test.ts')!, /names 'claimTurn'/)
  // Through a helper and a `.js` ending, and not the neighbour that imports something else.
  assert.deepEqual(chosen('packages/functions/src/lib/queue.ts').tests, [
    'packages/functions/test/queue.test.ts',
  ])
  assert.deepEqual(chosen('docs/notes.md'), { tests: [], why: chosen().why, blind: new Map() })
  // What cannot be traced asks for the full suite and chooses nothing by itself.
  const lock = chosen('bun.lock', 'packages/functions/test/lib/fixtures/unit-setup.ts')
  assert.deepEqual([lock.tests, lock.blind.size], [[], 2])
})

void test('a test that runs the whole app is chosen by the routes it calls', () => {
  // The break this comes from: middleware on a route that only a command's own code names.
  assert.deepEqual(chosen('packages/functions/src/middleware/access.middleware.ts').tests, [
    'scripts/lead.test.ts',
  ])
  assert.deepEqual(chosen('packages/functions/src/wirings/other.http.ts').tests, [
    'packages/functions/test/other.test.ts',
  ])
  // And by what the command imports.
  assert.deepEqual(chosen('packages/functions/src/lib/clock.ts').tests, [
    'packages/functions/test/clock.test.ts',
    'scripts/lead.test.ts',
  ])
})

void test('a file that most tests reach runs only the nearest of them, and says so', () => {
  const many: Record<string, string> = {
    'packages/functions/src/lib/base.ts': 'export const base = 1',
    'packages/functions/src/lib/far.ts': `import { base } from './base.js'`,
    'packages/functions/test/near.test.ts': `import { base } from '../src/lib/base.js'`,
  }
  for (let at = 0; at < 30; at++)
    many[`packages/functions/test/far-${at}.test.ts`] = `import '../src/lib/far.js'`
  const all = { files: Object.keys(many), read: (file: string) => many[file] }
  const { tests, blind } = affectedTests(all, ['packages/functions/src/lib/base.ts'])
  assert.deepEqual([...tests.keys()], ['packages/functions/test/near.test.ts'])
  assert.match([...blind.values()].join(), /reaches 31 of 31 .* only the 1 nearest/)
})

void test('a relative import of a generated folder is reported, its alias is not', () => {
  const ignored = (folders: string[]) => folders.filter((folder) => folder.includes('.pikku'))
  assert.deepEqual(generatedImports(repo, ignored), [
    'packages/functions/src/lib/manifest.ts imports ../../.pikku/mcp/mcp.gen.json',
    'packages/functions/test/server.ts imports ../.pikku/pikku-bootstrap.gen.js',
  ])
})

void test('steps run only for what a change can break', () => {
  const running = (...changed: string[]) =>
    plan(changed, guards)
      .filter((step) => !step.skip)
      .map((step) => step.name)
  const docs = plan(['docs/notes.md', 'README.md'], guards)
  assert.deepEqual(
    docs.filter((step) => !step.skip).map((step) => [step.name, step.heavy]),
    [['tests (3 files)', false]],
  )
  assert.ok(docs.every((step) => step.skip !== ''))
  assert.deepEqual(running('packages/functions/src/lib/queue.ts'), [
    'pikku all',
    'build',
    'tsc',
    'apps/app tsc',
    'lint',
    'apps/app lint',
    'format',
    'tests (3 files)',
  ])
  assert.deepEqual(running('db/sqlite/0001-first.sql').slice(0, 2), [
    'pikku db codegen',
    'pikku all',
  ])
  assert.deepEqual(running('release/version.ts'), [
    'apps/updates types',
    'apps/updates tests',
    'tests (3 files)',
  ])
  const rust = (...changed: string[]) =>
    plan(changed, guards).find((step) => step.name === 'cargo test')!
  assert.deepEqual(rust('apps/app/src-tauri/src/menu.rs').run.slice(4), ['--', 'menu'])
  assert.deepEqual(
    rust('apps/app/src-tauri/src/menu.rs', 'apps/app/src-tauri/Cargo.toml').run.slice(4),
    [],
  )
  // The same flags, folders and paths as the unit command CI runs.
  const unit: string = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
    .scripts['test:unit']
  const tests = plan([], guards).at(-1)!.run.join(' ')
  assert.match(tests, /^bun --no-env-file test --timeout 60000 --preload (\S+) \.\/scripts\//)
  assert.ok(unit.includes(/--preload (\S+)/.exec(tests)![1]))
  assert.ok(unit.endsWith(testRoots.map((root) => `./${root}`).join(' ')))
})
