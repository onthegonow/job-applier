// bun deploy/build.ts [--host]
//
// Builds the update server as one program with its migrations beside it, in `.deploy/updates`.
// It is built for the Linux server whichever computer runs this. `--host` builds for this
// computer instead, to try it here.
import { execFileSync } from 'node:child_process'
import { cpSync, existsSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'

const app = resolve(import.meta.dirname, '..')
const built = join(app, '.deploy/standalone/updates-dist')
const out = join(app, '.deploy/updates')
const host = process.argv.includes('--host')
const env = {
  ...process.env,
  // Compiling ahead of time is experimental in Bun and does not build for another kind of computer.
  PIKKU_COMPILE_AOT: '0',
  ...(host ? {} : { PIKKU_COMPILE_TARGET: 'bun-linux-x64' }),
}
const pikku = (...words: string[]) =>
  execFileSync('bunx', ['--bun', 'pikku', ...words], { cwd: app, env, stdio: 'inherit' })

rmSync(join(app, '.deploy'), { recursive: true, force: true })
pikku('all')
pikku('deploy', 'plan', '-p', 'standalone', '--platform-services', './src/platform-services.ts')
pikku('deploy', 'apply', '-p', 'standalone', '--runtime', 'bun', '--from-plan')
// A library built for this computer would not load on the server.
if (!host && existsSync(join(built, 'sqlite-extensions')))
  throw new Error('The build holds a SQLite library. Keep db.sqliteExtensions empty.')
cpSync(join(built, 'updates'), join(out, 'updates'))
cpSync(join(built, 'db'), join(out, 'db'), { recursive: true })
console.log(out)
