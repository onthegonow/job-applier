import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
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
  assert.deepEqual(overBudget({ a: 2000, b: 2000 }, limits), [])
  assert.deepEqual(overBudget({ a: 2100, b: 2000, c: 1000 }, limits), [
    'a took 2.1s, allowed 2s',
    'All files together took 5.1s, allowed 5s',
  ])
  // A slow machine slows every file, and one slow file does not make a slow machine.
  const recorded = { a: 1000, b: 1000, c: 1000, tiny: 1 }
  assert.equal(slowness({ a: 1500, b: 1500, c: 9000, tiny: 90, added: 5000 }, recorded), 1.5)
  assert.equal(slowness({ a: 4000, b: 4000, c: 4000 }, recorded), 1.5)
})
