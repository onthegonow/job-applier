import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

// Only the provider adapters may name a provider. The baseline lists the names that
// were already elsewhere. It may only shrink, and reaches {} at the end of stage 2.
const root = fileURLToPath(new URL('..', import.meta.url))
const scanned = ['packages/functions/src', 'apps/app/src', 'apps/app/messages', 'scripts']
const adapters = 'packages/functions/src/providers/adapters/'
const vendor = /codex|claude|cua_repl/i

const inScope = (file: string) =>
  /\.(ts|tsx|mjs|json)$/.test(file) &&
  !file.endsWith('.gen.ts') &&
  !/\.test\.[a-z]+$|(^|\/)test\//.test(file) &&
  !file.startsWith(adapters)

function counts(): Record<string, number> {
  const tracked = execFileSync('git', ['ls-files', '-z', '--', ...scanned], {
    cwd: root,
    encoding: 'utf8',
  })
  const found: Record<string, number> = {}
  for (const file of tracked.split('\0').filter(inScope)) {
    const path = join(root, file)
    if (!existsSync(path)) continue
    const lines = readFileSync(path, 'utf8')
      .split('\n')
      .filter((line) => vendor.test(line)).length
    if (lines) found[file] = lines
  }
  return found
}

void test('provider names do not spread outside the adapters', () => {
  const baseline: Record<string, number> = JSON.parse(
    readFileSync(join(root, 'provider-boundary-baseline.json'), 'utf8'),
  )
  const found = counts()
  const grown = Object.entries(found)
    .filter(([file, lines]) => lines > (baseline[file] ?? 0))
    .map(([file, lines]) => `${file}: ${lines}, allowed ${baseline[file] ?? 0}`)
  const stale = Object.entries(baseline)
    .filter(([file, lines]) => (found[file] ?? 0) < lines)
    .map(([file, lines]) => `${file}: ${found[file] ?? 0}, baseline ${lines}`)
  assert.deepEqual(grown, [], 'Name a provider only inside providers/adapters')
  assert.deepEqual(stale, [], 'Lower these counts in provider-boundary-baseline.json')
})
