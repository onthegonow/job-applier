import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { budget, overBudget, slowness } from './test-budget.ts'
import { generatedImports, isTest, testRoots } from './verify.ts'

// Pikku owns waiting, retries, recovery and app files (see AGENTS.md). The baseline
// lists hand-rolled code that was already here. It may only shrink.
const root = fileURLToPath(new URL('..', import.meta.url))
const source = 'packages/functions/src'
const handRolled =
  /\bsetInterval\(|\bleaseUntil\b|\blease_until\b|\bwriteJson\(|(?<!\bcontent\.)\bwriteFile(Sync)?\(|\bBun\.write\(/

function counts(): Record<string, number> {
  const tracked = execFileSync('git', ['ls-files', '-z', '--', source], {
    cwd: root,
    encoding: 'utf8',
  })
  const found: Record<string, number> = {}
  for (const file of tracked.split('\0')) {
    if (!file.endsWith('.ts') || /\.gen(\.d)?\.ts$/.test(file)) continue
    const lines = readFileSync(join(root, file), 'utf8')
      .split('\n')
      .filter((line) => handRolled.test(line)).length
    if (lines) found[file] = lines
  }
  return found
}

void test('hand-rolled timers, leases and file writes do not spread', () => {
  const baseline: Record<string, number> = JSON.parse(
    readFileSync(join(root, 'pikku-native-baseline.json'), 'utf8'),
  )
  const grown = Object.entries(counts())
    .filter(([file, lines]) => lines > (baseline[file] ?? 0))
    .map(([file, lines]) => `${file}: ${lines}, allowed ${baseline[file] ?? 0}`)
  assert.deepEqual(grown, [], 'Use a Pikku workflow or the content service. See AGENTS.md')
})

// Test data is made up. An address of a real person, employer or posting never gets into git: only
// reserved names may appear, and on the two sites the app works with, only made-up pages.
const inventedHost =
  /(?:^|\.)(?:example|test|invalid|localhost)$|(?:^|\.)example\.(?:com|org|net)$|^127\.0\.0\.1$/
const service = ['sheets.googleapis.com', 'updates.benpollack.tech']
const inventedPage =
  /^\/(?:in\/(?:synthetic[\w-]*|example|alex|sam-example|other|third|mutual|operator|p?\$\{\w+\})?|messaging\/thread\/1|jobs\/search|jobs\/view\/(?:\d{1,3}|123456|90000000\d\d|\$\{[\w.]+\})?|feed|login|test-sign-(?:in|out))?\/?(?:[?#].*)?$/
/** The addresses in a text that nobody made up. */
function realAddresses(text: string) {
  const mail = [...text.matchAll(/[\w.+-]+@((?:[\w-]+\.)+[a-z]{2,})\b/gi)].filter(
    ([, host]) => !inventedHost.test(host),
  )
  const links = [...text.matchAll(/\bhttps?:\/\/([\w.-]+\.[\w-]+)([^\s'"`)<>\\,]*)/g)].filter(
    ([, host, rest]) =>
      !inventedHost.test(host) &&
      !service.includes(host) &&
      !(/^(?:www\.)?linkedin\.com$/.test(host) && inventedPage.test(rest)),
  )
  return [...mail, ...links].map(([found]) => found)
}

void test('test data names no real address', () => {
  const folder = 'packages/functions/test'
  const list = ['ls-files', '-z', '-co', '--exclude-standard', folder]
  const files = execFileSync('git', list, { cwd: root, encoding: 'utf8' }).split('\0')
  const found = files
    .filter((file) => file && existsSync(join(root, file)))
    // Only the places: a failure must not print the address into a log.
    .flatMap((file) => {
      const { length } = realAddresses(readFileSync(join(root, file), 'utf8'))
      return length ? [`${file}: ${length}`] : []
    })
  assert.deepEqual(found, [], 'Use invented names and .example addresses in tests')
  const real = ['a@mail.' + 'com', 'https://jobs.' + 'io/1', 'https://linkedin.' + 'com/in/x-1/']
  assert.deepEqual(realAddresses(real.join(' ')), real)
  assert.deepEqual(realAddresses('a@b.example https://www.linkedin.com/in/alex/'), [])
})

// A folder git ignores is generated, so a clean checkout does not have it until the build fills
// it in. Reach it by its alias (`#pikku/...`), never by a relative path. This list may only shrink.
const translations = ['apps/app/src/i18n/messages.ts imports ../paraglide/']

void test('source never imports a generated folder by a relative path', () => {
  const files = execFileSync('git', ['ls-files', '-z', '--', source, 'apps/app/src', 'scripts'], {
    cwd: root,
    encoding: 'utf8',
  })
  const ignored = (folders: string[]) =>
    spawnSync('git', ['check-ignore', '-z', '--stdin'], {
      cwd: root,
      encoding: 'utf8',
      input: folders.join('\0'),
    })
      .stdout.split('\0')
      .filter(Boolean)
  const found = generatedImports(
    {
      files: files.split('\0').filter(Boolean),
      read: (file) => readFileSync(join(root, file), 'utf8'),
    },
    ignored,
  )
  assert.deepEqual(
    found.filter((line) => !translations.some((known) => line.startsWith(known))),
    [],
    'Import generated code by its alias, or read it from Pikku at run time',
  )
})

void test('the test suite stays within its budget', () => {
  const tracked = execFileSync(
    'git',
    ['ls-files', '-z', '-co', '--exclude-standard', ...testRoots],
    {
      cwd: root,
      encoding: 'utf8',
    },
  )
  const files = new Set(tracked.split('\0').filter(isTest))
  assert.ok(files.size > 0)
  assert.ok(
    files.size <= budget.files,
    `${files.size} test files, allowed ${budget.files}. See "When the test budget fails" in AGENTS.md`,
  )
  // CI checks the times with this.
  const limits = { files: 9, fileSeconds: 2, totalSeconds: 5 }
  // Files run side by side: together they may take longer than the whole run.
  assert.deepEqual(overBudget({ a: 2000, b: 2000, c: 2000 }, 5, limits), [])
  assert.deepEqual(overBudget({ a: 2100, b: 2000 }, 5.1, limits), [
    'a took 2.1s, allowed 2s',
    'The whole run took 5.1s, allowed 5s',
  ])
  for (const seconds of [0, NaN])
    assert.deepEqual(overBudget({}, seconds, limits), [
      'Bun wrote no times',
      'The time of the whole run was not measured',
    ])
  // A slow machine slows every file, and one slow file does not make a slow machine.
  const recorded = { a: 1000, b: 1000, c: 1000, tiny: 1 }
  assert.equal(slowness({ a: 1500, b: 1500, c: 9000, tiny: 90, added: 5000 }, recorded), 1.5)
  assert.equal(slowness({ a: 4000, b: 4000, c: 4000 }, recorded), 1.5)
})
