import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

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
