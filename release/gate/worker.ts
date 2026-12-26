// The invite gate: a Cloudflare Worker in front of a private R2 bucket. It gives a file
// to nobody without an active invite code, and changes nothing in the bucket.
import {
  archiveKey,
  channelKey,
  codeHash,
  codePattern,
  imageKey,
  inviteKey,
  releaseKey,
  type Invite,
  type Pointer,
  type Release,
} from '../layout.ts'
import { newerVersion, versionPattern } from '../version.ts'

type Stored = { body: ReadableStream | null; size: number; json: () => Promise<unknown> }
/** The part of an R2 bucket this uses. */
export type Bucket = { get: (key: string) => Promise<Stored | null> }

const headers = {
  'Cache-Control': 'private, no-store',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
}
const reply = (status: number, text?: string) => new Response(text ?? null, { status, headers })
const refused = () => reply(401, 'This invite no longer works.')

async function read<T>(bucket: Bucket, key: string) {
  const found = await bucket.get(key)
  return found ? ((await found.json()) as T) : null
}

async function invited(bucket: Bucket, code: string | undefined) {
  if (!code || !codePattern.test(code)) return null
  const invite = await read<Invite>(bucket, inviteKey(await codeHash(code)))
  return invite?.active === true ? invite : null
}

/** The version this person is offered. */
async function offered(bucket: Bucket, { channel }: Invite) {
  return (await read<Pointer>(bucket, channelKey(channel)))?.version ?? null
}

async function file(bucket: Bucket, key: string, name: string, type: string) {
  const found = await bucket.get(key)
  if (!found) return reply(404)
  return new Response(found.body, {
    headers: {
      ...headers,
      'Content-Type': type,
      'Content-Length': String(found.size),
      'Content-Disposition': `attachment; filename="${name}"`,
    },
  })
}

export async function gate(request: Request, bucket: Bucket): Promise<Response> {
  if (request.method !== 'GET') return reply(405)
  const url = new URL(request.url)
  const [first, second, ...rest] = url.pathname.split('/').slice(1)

  // The person's own link, opened in a browser, which cannot send a header.
  if (first === 'install' && !rest.length) {
    const invite = await invited(bucket, second)
    if (!invite) return refused()
    const version = await offered(bucket, invite)
    if (!version) return reply(404, 'There is no release yet.')
    const name = `Job Applier ${version}.dmg`
    return file(bucket, imageKey(version), name, 'application/x-apple-diskimage')
  }

  if (first !== 'v1') return reply(404)
  const code = /^Bearer (\S+)$/.exec(request.headers.get('Authorization') ?? '')?.[1]
  const invite = await invited(bucket, code)
  if (!invite) return refused()
  if (second === 'invite' && !rest.length) return reply(204)

  if (second === 'updates' && rest.length === 3) {
    const [target, arch, current = ''] = rest
    if (!versionPattern.test(current)) return reply(400)
    const version = await offered(bucket, invite)
    const nothing = target !== 'darwin' || arch !== 'aarch64' || !version
    if (nothing || !newerVersion(version, current)) return reply(204)
    const release = await read<Release>(bucket, releaseKey(version))
    if (!release) return reply(503)
    return Response.json(
      {
        version,
        notes: release.notes,
        pub_date: release.date,
        url: `${url.origin}/v1/releases/${version}/app.tar.gz`,
        signature: release.signature,
      },
      { headers },
    )
  }

  if (second === 'releases' && rest.length === 2 && rest[1] === 'app.tar.gz') {
    const [version = ''] = rest
    const newest = await offered(bucket, invite)
    // Nobody gets a version before their channel does.
    if (!versionPattern.test(version) || !newest || newerVersion(version, newest)) return reply(404)
    return file(bucket, archiveKey(version), `${version}.tar.gz`, 'application/gzip')
  }
  return reply(404)
}

export default {
  fetch: (request: Request, env: { RELEASES: Bucket }) => gate(request, env.RELEASES),
}
