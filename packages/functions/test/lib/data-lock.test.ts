import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const source = fileURLToPath(new URL('../../src/lib/data-lock.ts', import.meta.url))

/** A process that takes the folder, says so, and keeps running. */
function server(dir: string) {
  const script = `
    const { lockDataFolder } = await import(${JSON.stringify(source)})
    await lockDataFolder(${JSON.stringify(dir)})
    console.log('held')
    setInterval(() => {}, 1000)`
  const child = spawn(process.execPath, ['-e', script], { stdio: ['ignore', 'pipe', 'pipe'] })
  let errors = ''
  child.stderr.on('data', (chunk) => (errors += chunk))
  const outcome = Promise.race([
    once(child.stdout, 'data').then(() => 'held'),
    once(child, 'exit').then(() => errors),
  ])
  return { child, outcome }
}

void test('one process holds a data folder until it ends, however it ends', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'data-lock-'))
  const dir = join(root, 'data')
  const children: ReturnType<typeof server>['child'][] = []
  t.after(() => {
    for (const child of children) child.kill('SIGKILL')
    rmSync(root, { recursive: true, force: true })
  })
  const start = async () => {
    const next = server(dir)
    children.push(next.child)
    return { child: next.child, outcome: await next.outcome }
  }

  const first = await start()
  assert.equal(first.outcome, 'held')
  assert.match((await start()).outcome, /Another Job Applier server is already using/)
  first.child.kill('SIGKILL')
  await once(first.child, 'exit')
  assert.equal((await start()).outcome, 'held')
})
