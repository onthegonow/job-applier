import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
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

function run(script: string) {
  return new Promise<string>((done) => {
    execFile(process.execPath, ['-e', script], { timeout: 10_000 }, (error, out, errors) =>
      done(error ? errors : out),
    )
  })
}

// The packaged entry picks its SQLite library after it builds the config, and
// Bun refuses that once any database has been opened.
void test('taking the lock leaves SQLite unloaded', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'data-lock-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const output = await run(`
    const { lockDataFolder } = await import(${JSON.stringify(source)})
    await lockDataFolder(${JSON.stringify(dir)})
    const { Database } = await import('bun:sqlite')
    try { Database.setCustomSQLite('/nowhere/libsqlite3.dylib') }
    catch (error) { if (/already loaded/.test(error.message)) throw error }
    console.log('unloaded')`)
  assert.equal(output.trim(), 'unloaded')
})

void test('a program the server started does not keep the folder', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'data-lock-'))
  let left = 0
  t.after(() => {
    if (left) process.kill(left, 'SIGKILL')
    rmSync(dir, { recursive: true, force: true })
  })
  const lock = `
    const { lockDataFolder } = await import(${JSON.stringify(source)})
    await lockDataFolder(${JSON.stringify(dir)})`
  left = Number(
    await run(`${lock}
      const { spawn } = await import('node:child_process')
      const child = spawn('/bin/sleep', ['30'], { detached: true, stdio: 'ignore' })
      child.unref()
      console.log(child.pid)
      process.exit(0)`),
  )
  assert.ok(left > 0)
  assert.equal((await run(`${lock}\n console.log('held')`)).trim(), 'held')
})
