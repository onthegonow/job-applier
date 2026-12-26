import { createHash, createPublicKey, verify } from 'node:crypto'
import { readFileSync } from 'node:fs'

// The check the installed app will make, so that a release it would refuse is never published.
// Both values are minisign files, encoded once more by Tauri.
const decode = (text: string) => Buffer.from(text, 'base64')
const lines = (text: string) => decode(text).toString('utf8').trimEnd().split('\n')
const spki = Buffer.from('302a300506032b6570032100', 'hex')
const trusted = 'trusted comment: '

/** Whether a signature names this key. `checkSignature` proves it when the release is made. */
export function signedBy(signature: string, publicKey: string) {
  const id = (text: string) => decode(lines(text)[1] ?? '').subarray(2, 10)
  return id(publicKey).length === 8 && id(publicKey).equals(id(signature))
}

/** Throws unless the key signed exactly this file for exactly this version. */
export function checkSignature(options: {
  file: string
  signature: string
  publicKey: string
  version: string
}) {
  const key = decode(lines(options.publicKey)[1] ?? '')
  const [, signed = '', comment = '', whole = ''] = lines(options.signature)
  const signature = decode(signed)
  if (key.length !== 42 || signature.length !== 74 || !comment.startsWith(trusted))
    throw new Error('The signature or the public key is not in the expected form.')
  if (!key.subarray(2, 10).equals(signature.subarray(2, 10)))
    throw new Error('The update was signed with another key than the one in the app.')
  const publicKey = createPublicKey({
    key: Buffer.concat([spki, key.subarray(10)]),
    format: 'der',
    type: 'spki',
  })
  const digest = createHash('blake2b512').update(readFileSync(options.file)).digest()
  const note = comment.slice(trusted.length)
  const bytes = signature.subarray(10)
  if (
    signature.toString('latin1', 0, 2) !== 'ED' ||
    !verify(null, digest, publicKey, bytes) ||
    !verify(null, Buffer.concat([bytes, Buffer.from(note)]), publicKey, decode(whole))
  )
    throw new Error('The signature does not match the update.')
  const version = note
    .split('\t')
    .find((field) => field.startsWith('version:'))
    ?.slice('version:'.length)
  if (version !== options.version)
    throw new Error(`The update was signed for version ${version}, not ${options.version}.`)
}
