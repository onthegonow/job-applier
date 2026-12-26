import { spawnSync } from 'node:child_process'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join } from 'node:path'
import settings from '../../release/settings.json' with { type: 'json' }

/** Where releases and invites are kept. */
export type Bucket = {
  /** The text stored under `key`, or null when nothing is. Any other trouble throws. */
  read: (key: string) => string | null
  write: (key: string, text: string) => void
  upload: (key: string, file: string, type: string) => void
}

export const readJson = <T>(bucket: Bucket, key: string) => {
  const text = bucket.read(key)
  return text === null ? null : (JSON.parse(text) as T)
}
export const writeJson = (bucket: Bucket, key: string, value: unknown) =>
  bucket.write(key, JSON.stringify(value))

/** A folder in place of the bucket, for a dry run and for tests. */
export function folderBucket(folder: string): Bucket {
  const place = (key: string) => {
    const path = join(folder, key)
    mkdirSync(dirname(path), { recursive: true })
    return path
  }
  return {
    read: (key) => (existsSync(join(folder, key)) ? readFileSync(join(folder, key), 'utf8') : null),
    write: (key, text) => {
      writeFileSync(place(key) + '.part', text)
      renameSync(place(key) + '.part', place(key))
    },
    upload: (key, file) => copyFileSync(file, place(key)),
  }
}

type Run = (
  args: string[],
  input?: string,
) => { status: number | null; stdout: string; stderr: string }
const wrangler: Run = (args, input) =>
  spawnSync('bunx', ['wrangler@4.177.0', 'r2', 'object', ...args, '--remote'], {
    encoding: 'utf8',
    input,
    maxBuffer: 16 * 1024 * 1024,
  })

/** The real bucket, through Cloudflare's own tool and the owner's own sign-in. */
export function r2Bucket(run: Run = wrangler): Bucket {
  const at = (key: string) => `${settings.bucket}/${key}`
  const checked = (args: string[], input?: string) => {
    const { status, stderr } = run(args, input)
    if (status !== 0) throw new Error(`Cloudflare refused: ${stderr.trim()}`)
  }
  return {
    read: (key) => {
      const { status, stdout, stderr } = run(['get', at(key), '--pipe'])
      if (status === 0) return stdout
      // Only a clear "not there" counts. A lost connection must not look like an empty bucket.
      if (/specified key does not exist/i.test(stderr)) return null
      throw new Error(`Cloudflare did not answer: ${stderr.trim()}`)
    },
    write: (key, text) =>
      checked(['put', at(key), '--pipe', '--content-type', 'application/json'], text),
    upload: (key, file, type) => checked(['put', at(key), '--file', file, '--content-type', type]),
  }
}

/** `--dry-run <folder>` keeps everything on this computer. */
export function chooseBucket(args: string[]) {
  const at = args.indexOf('--dry-run')
  if (at === -1) return { bucket: r2Bucket(), rest: args, dryRun: null }
  const folder = args[at + 1]
  if (!folder) throw new Error('Give a folder after --dry-run.')
  return { bucket: folderBucket(folder), rest: args.toSpliced(at, 2), dryRun: folder }
}
