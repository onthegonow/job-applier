import { randomBytes } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { codeHash, inviteKey, type Channel, type Invite } from '../../release/layout.ts'
import { writeJson, type Bucket } from './bucket.ts'

/** Names never leave this file. The bucket holds only a hash, a channel and on or off. */
export const namesFile = join(
  homedir(),
  'Library/Application Support/Job Applier Releases/invites.json',
)
type Named = Invite & { name: string; hash: string; created: string }

function load(file: string): Named[] {
  return existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as Named[]) : []
}
function save(file: string, invites: Named[]) {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
  writeFileSync(file + '.part', JSON.stringify(invites, null, 2), { mode: 0o600 })
  chmodSync(file + '.part', 0o600)
  renameSync(file + '.part', file)
}

// 32 letters and digits that are not mistaken for each other, so 5 bits each.
const letters = 'abcdefghjkmnpqrstuvwxyz023456789'
export const newCode = () =>
  Array.from(randomBytes(26), (byte) => letters[byte % letters.length]).join('')

/** Gives the new code. It is shown once and kept nowhere. */
export async function addInvite(bucket: Bucket, file: string, name: string, channel: Channel) {
  const invites = load(file)
  if (!name.trim()) throw new Error('Give a name.')
  if (invites.some((invite) => invite.name === name && invite.active))
    throw new Error(`${name} already has an invite. Turn it off first to make a new one.`)
  const code = newCode()
  const hash = await codeHash(code)
  const invite = { channel, active: true }
  // The name first: a code that works but belongs to nobody here could not be turned off.
  save(file, [...invites, { name, hash, ...invite, created: new Date().toISOString() }])
  writeJson(bucket, inviteKey(hash), invite)
  return code
}

export function turnOff(bucket: Bucket, file: string, name: string) {
  const invites = load(file)
  const theirs = invites.filter((invite) => invite.name === name)
  if (!theirs.length) throw new Error(`Nobody here is called ${name}.`)
  // The bucket first, so "off" in the list always means off.
  for (const { hash, channel } of theirs)
    writeJson(bucket, inviteKey(hash), { channel, active: false } satisfies Invite)
  save(
    file,
    invites.map((invite) => (invite.name === name ? { ...invite, active: false } : invite)),
  )
}

export const listInvites = (file: string) =>
  load(file).map(
    ({ name, channel, active, created }) =>
      `${active ? 'on ' : 'off'}  ${channel.padEnd(8)}  ${created.slice(0, 10)}  ${name}`,
  )
