import { randomBytes, timingSafeEqual } from 'node:crypto'
import { join } from 'node:path'
import {
  digest,
  jobApplierPaths,
  localIntakeUrl,
  previewCopy,
  readJson,
  writeJson,
} from '../job-applier/storage.js'

type Access = { url: string; token: string }

export const accessFile = () => join(jobApplierPaths().local, 'assistant-access.json')

/**
 * Where the desktop plugin finds this server, and the token it must present. The file is
 * readable by this user only. The token stays the same when the address changes.
 *
 * An ordinary file on purpose: a separate program reads it, and Pikku's content service
 * cannot limit a file to one user.
 */
export function assistantAccess(): Access {
  const url = localIntakeUrl('/api')
  const current = readJson<Access | null>(accessFile(), null)
  if (current?.url === url) return current
  const access = { url, token: current?.token ?? randomBytes(32).toString('base64url') }
  writeJson(accessFile(), access)
  return access
}

export function allowsAssistant(authorization: string | null | undefined): boolean {
  const current = previewCopy() ? null : readJson<Access | null>(accessFile(), null)
  if (!current || !authorization) return false
  // Digests have one length, which the comparison needs.
  return timingSafeEqual(
    Buffer.from(digest(authorization)),
    Buffer.from(digest('Bearer ' + current.token)),
  )
}

/** The thread chosen with `bun run lead bind`. The plugin's waiter reads the same file. */
export function chosenThread(): string | null {
  const file = join(jobApplierPaths().local, 'lead', 'binding.json')
  return readJson<{ thread: string } | null>(file, null)?.thread ?? null
}
