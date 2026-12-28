import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'

const root = resolve(import.meta.dirname, '../..')
const mac = process.platform === 'darwin'
/** High, so that no real release can be mistaken for one of these. */
export const versions = { old: '9000.0.1', next: '9000.0.2' } as const
export const productName = 'Job Applier UpdateTest'

function sh(command: string[], cwd: string, env: Record<string, string> = {}) {
  const result = Bun.spawnSync(command, {
    cwd,
    env: { ...process.env, ...env },
    stdout: 'pipe',
    stderr: 'pipe',
  })
  if (result.exitCode !== 0)
    throw new Error(
      `${command.join(' ')} failed:\n${(result.stdout.toString() + result.stderr.toString()).slice(-4000)}`,
    )
  return result.stdout.toString()
}

export type Built = {
  /** The old app, to be copied for each test. */
  app: string
  /** The next version as an update archive. */
  archive: string
  signature: string
  /** The same archive, signed for another version and with another key. */
  signatureForOther: string
  signatureByOther: string
  executable: (app: string) => string
}

/**
 * Builds two versions of UpdateTest from the last commit, in a copy under the home folder.
 * The next one has one more migration. `port` is where the test's update server listens.
 */
export function build(port: number): Built {
  const cache = join(homedir(), '.cache/job-applier-update-test')
  mkdirSync(cache, { recursive: true })
  const place = mkdtempSync(join(cache, 'build-'))
  const copy = join(place, 'source')
  const target = join(cache, 'target')
  try {
    sh(['git', 'clone', '--quiet', '--no-hardlinks', root, copy], place)
    // The commit under test, also when it is on no branch.
    const commit = sh(['git', 'rev-parse', 'HEAD'], root).trim()
    sh(['git', 'checkout', '--quiet', '--detach', commit], copy)
    sh(['bun', 'install', '--frozen-lockfile'], copy)
    const wirings = join(copy, 'packages/functions/src/wirings')
    for (const [from, to] of [
      ['sends.ts.txt', 'update-test-sends.ts'],
      ['route.ts.txt', 'update-test.http.ts'],
    ] as const)
      cpSync(join(root, 'scripts/update-e2e', from), join(wirings, to))
    const tauri = join(copy, 'node_modules/.bin/tauri')
    const keys = ['key', 'other'].map((name) => join(place, name))
    for (const key of keys)
      sh([tauri, 'signer', 'generate', '--ci', '--password', 'test', '--write-keys', key], place)

    const one = (version: string) => {
      const file = join(copy, 'package.json')
      const source = JSON.parse(readFileSync(file, 'utf8')) as object
      writeFileSync(file, JSON.stringify({ ...source, version }, null, 2))
      sh(['bunx', '--bun', 'pikku', 'bootstrap'], copy)
      sh(['bunx', '--bun', 'pikku', 'db', 'codegen'], copy)
      sh(['bun', 'run', 'build'], copy)
      rmSync(join(copy, '.deploy/standalone/root-dist'), { recursive: true, force: true })
      sh(['bunx', '--bun', 'pikku', 'deploy', 'plan', '-p', 'standalone'], copy)
      sh(['bun', 'scripts/hide-build-paths.mjs'], copy)
      const apply = ['deploy', 'apply', '-p', 'standalone', '--runtime', 'bun', '--from-plan']
      // As scripts/package-mac.mjs builds it.
      sh(['env', 'PIKKU_COMPILE_AOT=0', 'bunx', '--bun', 'pikku', ...apply], copy)
      const shell = join(copy, 'apps/app/src-tauri')
      const settings = {
        plugins: {
          updater: {
            pubkey: readFileSync(keys[0] + '.pub', 'utf8'),
            endpoints: [
              `http://127.0.0.1:${port}/v1/updates/{{target}}/{{arch}}/{{current_version}}`,
            ],
          },
        },
      }
      const config = [
        // Linux has no `.app`. It builds the same program to test everything but the swap.
        ...(mac ? [] : ['--config', join(shell, 'tauri.macos.conf.json')]),
        ...['--config', join(shell, 'tauri.updatetest.conf.json')],
        ...['--config', JSON.stringify(settings)],
      ]
      const kind = mac ? ['--bundles', 'app'] : ['--no-bundle']
      // Tauri copies the migrations here and never removes one, so an earlier build's stay.
      rmSync(join(target, 'debug/db'), { recursive: true, force: true })
      sh([tauri, 'build', '--debug', ...kind, ...config], join(copy, 'apps/app'), {
        CARGO_TARGET_DIR: target,
      })
      const built = join(place, version, `${productName}.app`)
      mkdirSync(dirname(built), { recursive: true })
      if (mac)
        sh(['/usr/bin/ditto', join(target, `debug/bundle/macos/${productName}.app`), built], place)
      else {
        const programs = join(built, 'Contents/MacOS')
        mkdirSync(programs, { recursive: true })
        for (const name of ['job-applier', 'pikku-server'])
          cpSync(join(target, 'debug', name), join(programs, name))
        // Where Tauri looks for its resources on Linux.
        const resources = join(built, 'Contents/lib', productName, 'db')
        cpSync(join(target, 'debug/db'), resources, { recursive: true })
      }
      return built
    }

    const app = one(versions.old)
    writeFileSync(
      join(copy, 'db/sqlite/0999-update-test.sql'),
      'CREATE TABLE update_test (id INTEGER PRIMARY KEY NOT NULL);\n',
    )
    const next = one(versions.next)
    const archive = join(place, 'app.tar.gz')
    sh(['tar', '-czf', archive, '-C', dirname(next), basename(next)], place, {
      COPYFILE_DISABLE: '1',
    })
    const sign = (key: string, version: string) => {
      sh(
        [tauri, 'signer', 'sign', '-f', key, '-p', 'test', '--app-version', version, archive],
        place,
      )
      return readFileSync(archive + '.sig', 'utf8').trim()
    }
    const built = {
      app,
      archive,
      signature: sign(keys[0]!, versions.next),
      signatureForOther: sign(keys[0]!, '8999.0.0'),
      signatureByOther: sign(keys[1]!, versions.next),
    }
    rmSync(copy, { recursive: true, force: true })
    writeFileSync(join(place, 'built.json'), JSON.stringify({ ...built, port }))
    return withExecutable(built)
  } catch (error) {
    rmSync(place, { recursive: true, force: true })
    throw error
  }
}

const withExecutable = (built: Omit<Built, 'executable'>): Built => ({
  ...built,
  executable: (app) => join(app, 'Contents/MacOS/job-applier'),
})

/** An earlier build, so that a failing test can be tried again quickly. */
export function reuse(folder: string): Built & { port: number } {
  const file = join(folder, 'built.json')
  if (!existsSync(file)) throw new Error(`${file} is not there.`)
  const { port, ...built } = JSON.parse(readFileSync(file, 'utf8')) as Built & { port: number }
  return { ...withExecutable(built), port }
}
