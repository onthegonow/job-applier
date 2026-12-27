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

type Answer = { status: number | null; stdout: string; stderr: string }
/** One request. `config` is curl's own settings text, so the token is never on a command line. */
export type Curl = (args: string[], config: string) => Answer
const curl: Curl = (args, config) =>
  spawnSync('/usr/bin/curl', ['--silent', '--show-error', '--config', '-', ...args], {
    encoding: 'utf8',
    input: config,
    maxBuffer: 16 * 1024 * 1024,
  })

/** The owner token: from the environment, or from this Mac's Keychain. It is never printed. */
export function ownerToken() {
  const named = process.env.JOB_APPLIER_UPDATES_TOKEN
  if (named) return named
  const args = ['find-generic-password', '-s', 'job-applier-updates-owner', '-w']
  const found = spawnSync('/usr/bin/security', args, { encoding: 'utf8' })
  if (found.status !== 0 || !found.stdout.trim())
    throw new Error('The owner token is not in the Keychain. See docs/update-server.md.')
  return found.stdout.trim()
}

const places: [RegExp, (name: string) => string][] = [
  [/^channels\/(\w+)\.json$/, (channel) => `/v1/owner/channels/${channel}`],
  [/^releases\/([\d.]+)\/release\.json$/, (version) => `/v1/owner/releases/${version}`],
  [/^invites\/([0-9a-f]+)\.json$/, (hash) => `/v1/owner/invites/${hash}`],
]
const files = /^releases\/([\d.]+)\/app\.(tar\.gz|dmg)$/

/**
 * The update server (apps/updates), asked as the owner. It keeps the same things under the
 * same names as a folder does, and checks every rule itself: a channel only moves forward,
 * and a version that was offered is never replaced.
 */
export function serverBucket(origin: string, token: string, run: Curl = curl): Bucket {
  const ask = (method: string, address: string, more: string[] = [], owner = true) => {
    const config = owner ? `header = "Authorization: Bearer ${token}"\n` : ''
    const request = ['--request', method, '--write-out', '\n%{http_code}', ...more, address]
    const { status, stdout, stderr } = run(request, config)
    if (status !== 0) throw new Error(`The update server did not answer: ${stderr.trim()}`)
    const at = stdout.lastIndexOf('\n')
    return { code: Number(stdout.slice(at + 1)), text: stdout.slice(0, at) }
  }
  const json = ['--header', 'Content-Type: application/json', '--data-binary']
  const said = (text: string) => {
    try {
      return JSON.parse(text) as { name?: string; message?: string }
    } catch {
      return {}
    }
  }
  const refused = (code: number, text: string) =>
    new Error(`The update server refused (${code}): ${said(text).message ?? 'no reason given'}`)
  const place = (key: string) => {
    for (const [pattern, path] of places) {
      const name = pattern.exec(key)?.[1]
      if (name) return origin + path(name)
    }
    throw new Error(`The update server keeps nothing called ${key}.`)
  }
  return {
    read: (key) => {
      const { code, text } = ask('GET', place(key))
      if (code === 200) return text
      // Only the server's own "not there" counts. A proxy's 404 must not look like an empty server.
      if (code === 404 && said(text).name === 'NotFoundError') return null
      throw refused(code, text)
    },
    write: (key, text) => {
      const { code, text: answer } = ask('POST', place(key), [...json, text])
      if (code !== 200 && code !== 204) throw refused(code, answer)
    },
    upload: (key, file, type) => {
      const [, version, kind] = files.exec(key) ?? []
      if (!version) throw new Error(`The update server keeps nothing called ${key}.`)
      const body = JSON.stringify({ file: kind === 'dmg' ? 'image' : 'archive' })
      const asked = ask('POST', `${origin}/v1/owner/releases/${version}/upload`, [...json, body])
      if (asked.code !== 200) throw refused(asked.code, asked.text)
      const { uploadUrl, uploadMethod } = JSON.parse(asked.text) as Record<string, string>
      // The address is the permission, so the token stays behind. Only this server gets a file.
      if (new URL(uploadUrl!).origin !== new URL(origin).origin)
        throw new Error('The update server named another address for the upload.')
      const send = ['--header', `Content-Type: ${type}`, '--upload-file', file]
      const sent = ask(uploadMethod ?? 'PUT', uploadUrl!, send, false)
      if (sent.code !== 200) throw refused(sent.code, sent.text)
    },
  }
}

/** `--dry-run <folder>` keeps everything on this computer. */
export function chooseBucket(args: string[]) {
  const at = args.indexOf('--dry-run')
  if (at === -1)
    return { bucket: serverBucket(settings.updateOrigin, ownerToken()), rest: args, dryRun: null }
  const folder = args[at + 1]
  if (!folder) throw new Error('Give a folder after --dry-run.')
  return { bucket: folderBucket(folder), rest: args.toSpliced(at, 2), dryRun: folder }
}
